package cli

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/activation"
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
			if fix && devHome() {
				return errDevActivation
			}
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
			if fix {
				report, err := fixMachine(ctx, l, db, version, r)
				if err != nil {
					return err
				}
				theme.Print(os.Stdout, tui.RenderActivation(th, report))
				if deps, err = doctorDeps(ctx, l, db, version, doctor.SourceCommand); err != nil {
					return err
				}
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
	cmd.Flags().BoolVar(&fix, "fix", false, "repara el servicio y la configuración de tus herramientas")
	return cmd
}

// fixMachine repara el servicio, si hace falta, y vuelve a configurar las herramientas. Que
// el servicio o el puerto fallen no es un error: lo dice el informe.
func fixMachine(ctx context.Context, l local, db *sql.DB, version string, r doctor.Report) (activation.Report, error) {
	lock, err := l.lockActivation(ctx)
	if err != nil {
		return activation.Report{}, err
	}
	defer func() { _ = lock.Unlock() }()
	a := l.activation(db, version, func(ctx context.Context) error { return repairService(ctx, l, r) })
	if err := a.Request(ctx); err != nil {
		return activation.Report{}, err
	}
	if err := a.OpenPort(ctx); err != nil {
		return activation.LoadReport(ctx, db)
	}
	return l.configureTools(ctx, a, lock)
}

// repairService reinstala el servicio si algo suyo falla. Si está bien no lo toca: el daemon
// se reiniciaría.
func repairService(ctx context.Context, l local, r doctor.Report) error {
	e, err := serviceEnv(l.home)
	if err != nil {
		return err
	}
	broken := slices.ContainsFunc(r.Checks, func(c harnesscfg.Finding) bool {
		return c.ID == "forge.service" && c.Status != harnesscfg.CheckOK
	})
	if st, err := service.CheckReceiver(ctx, e); err == nil && st.Installed && st.Err == nil && !broken {
		return nil
	}
	return installService(l)(ctx)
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
	h, err := l.harness(ctx, db)
	if err != nil {
		return doctor.Deps{}, err
	}
	stage, err := activation.Load(ctx, db, version)
	if err != nil {
		return doctor.Deps{}, err
	}
	store := l.credentials()
	d := doctor.Deps{
		Version: version, DB: db, Harness: h.Env,
		Service:  func(ctx context.Context) (service.Status, error) { return service.Check(ctx, svc) },
		Session:  store.Load,
		DeviceID: deviceID, MinCLIVersion: minVersion, Server: l.server, Source: source,
	}
	if stage.Collecting && !devHome() {
		d.Registry, d.Env = collectors(), l.collectEnv()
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

// serviceEnv es el sistema que ven setup, doctor --fix y uninstall. Es var solo para las pruebas.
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
