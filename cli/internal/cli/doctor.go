package cli

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/daemon"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/doctor"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/tui"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

// exitDoctorFailed es el código de salida de forge doctor con algún fallo
// (los avisos no cambian el código).
const exitDoctorFailed = 1

func newDoctorCmd(version string) *cobra.Command {
	var fix bool
	cmd := &cobra.Command{
		Use:   "doctor",
		Short: "Comprueba que Forge funciona en este equipo (--fix reaplica la configuración)",
		Args:  cobra.NoArgs,
		// Sin --ensure previo: doctor tiene que ver el daemon tal como está.
		Annotations: map[string]string{noEnsure: "true"},
		RunE: func(cmd *cobra.Command, _ []string) (err error) {
			ctx := cmd.Context()
			l, err := openLocal()
			if err != nil {
				return err
			}
			db, err := statedb.Open(ctx, l.home.StateDB())
			if err != nil {
				return err
			}
			defer func() { err = errors.Join(err, db.Close()) }()
			deps, err := doctorDeps(ctx, l, db, version, doctor.SourceCommand)
			if err != nil {
				return err
			}
			th := theme.Detect(os.Stdout)
			r := doctor.Run(ctx, deps)
			if fix && r.Fixable() {
				res, ferr := doctor.Fix(ctx, deps, r, installService(l))
				theme.Print(os.Stdout, "\n"+fixLines(th, res, ferr))
				r = doctor.Run(ctx, deps)
			}
			if err := doctor.Save(ctx, db, r); err != nil {
				return err
			}
			theme.Print(os.Stdout, tui.RenderDoctor(th, r))
			if r.Worst() == harnesscfg.CheckFail {
				return exitCode{code: exitDoctorFailed, err: tui.SilentError{Err: errors.New("doctor found failures")}}
			}
			return nil
		},
	}
	cmd.Flags().BoolVar(&fix, "fix", false, "reaplica la configuración de los harnesses y el servicio")
	return cmd
}

func fixLines(th theme.Theme, res doctor.FixResult, err error) string {
	var b strings.Builder
	for _, p := range res.Changed {
		b.WriteString(th.OK.Render(theme.IconDone+" Configurado ") + th.Code.Render(p) + "\n")
	}
	if res.Service {
		b.WriteString(th.OK.Render(theme.IconDone+" Servicio instalado y daemon en marcha") + "\n")
	}
	manual, rest := harnesscfg.ByHand(err)
	for _, m := range manual {
		b.WriteString(th.Highlight.Render(theme.IconWarn) + " " + th.Text.Render(m.Help()+".") + "\n")
	}
	for _, e := range rest {
		b.WriteString(th.Error.Render(theme.IconFail+" "+e.Error()) + "\n")
	}
	if b.Len() == 0 {
		b.WriteString(th.Muted.Render("Nada que reaplicar.") + "\n")
	}
	return b.String()
}

// doctorDeps monta las comprobaciones. Desde el daemon (SourceDaemon) no
// hay ping: el envío y el heartbeat ya dicen si el servidor responde.
func doctorDeps(ctx context.Context, l local, db *sql.DB, version, source string) (doctor.Deps, error) {
	svc, err := service.DefaultEnv(l.home)
	if err != nil {
		return doctor.Deps{}, err
	}
	deviceID, err := optional(device.ID(ctx, db))
	if err != nil {
		return doctor.Deps{}, err
	}
	minVersion, err := optional(statedb.Get(ctx, db, daemon.MinCLIVersionKey))
	if err != nil {
		return doctor.Deps{}, err
	}
	store := l.credentials()
	d := doctor.Deps{
		Version: version, Registry: collectors(), Env: l.collectEnv(), DB: db,
		Service:  func(ctx context.Context) (service.Status, error) { return service.Check(ctx, svc) },
		Session:  store.Load,
		DeviceID: deviceID, MinCLIVersion: minVersion, Server: l.server, Source: source,
	}
	if source == doctor.SourceCommand {
		d.Ping = func(ctx context.Context) error { return ping(ctx, l.server) }
	}
	return d, nil
}

// ping comprueba que el servidor responde (GET /healthz, público).
func ping(ctx context.Context, server string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(server, "/")+"/healthz", nil)
	if err != nil {
		return fmt.Errorf("build health request: %w", err)
	}
	res, err := httpClient().Do(req)
	if err != nil {
		return fmt.Errorf("reach server: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("server health: HTTP %d", res.StatusCode)
	}
	return nil
}

// serviceEnv es el sistema que ven setup y doctor --fix. Es var solo para las pruebas.
var serviceEnv = service.DefaultEnv

// installService instala (o reinstala) el receptor y el daemon y espera a que este
// arranque. Un *service.ReceiverError dice que solo falta el receptor.
func installService(l local) func(ctx context.Context) error {
	return func(ctx context.Context) error {
		e, err := serviceEnv(l.home)
		if err != nil {
			return err
		}
		err = service.Install(ctx, e)
		if err != nil && !errors.As(err, new(*service.ReceiverError)) {
			return err
		}
		if !service.WaitRunning(e, 10*time.Second) {
			return errors.New("el servicio está instalado, pero el daemon no arranca; mira por qué en ~/forge/logs")
		}
		return err
	}
}

// daemonDoctor es la comprobación horaria del daemon (sin red).
func daemonDoctor(l local, db *sql.DB, version string) func(ctx context.Context) error {
	return func(ctx context.Context) error {
		deps, err := doctorDeps(ctx, l, db, version, doctor.SourceDaemon)
		if err != nil {
			return err
		}
		return doctor.Save(ctx, db, doctor.Run(ctx, deps))
	}
}
