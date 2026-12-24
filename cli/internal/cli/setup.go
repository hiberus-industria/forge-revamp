package cli

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"charm.land/huh/v2"
	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/daemon"
	"github.com/hiberus-industria/forge/cli/internal/device"
	"github.com/hiberus-industria/forge/cli/internal/queue"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/setup"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
	"github.com/hiberus-industria/forge/cli/internal/tui"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

// backfillTimeout es lo máximo que setup espera al backfill del mes; después
// el daemon sigue solo y forge status muestra el avance.
const backfillTimeout = 10 * time.Minute

func newSetupCmd() *cobra.Command {
	var yes, noBrowser bool
	cmd := &cobra.Command{
		Use:   "setup",
		Short: "Deja Forge listo en este equipo: sesión, harnesses, servicio y el uso del mes",
		Args:  cobra.NoArgs,
		// setup instala el servicio él mismo.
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

			// 1. Sesión (si ya la hay, el equipo está registrado en este servidor y
			// el envío no está parado, no se repite).
			if need, err := needsLogin(ctx, l, db); err != nil {
				return err
			} else if need {
				if err := tui.RunLogin(ctx, os.Stdout, loginDeps(l, db, noBrowser)); err != nil {
					return err
				}
			}
			if err := keepServer(l); err != nil {
				return err
			}

			// 2. Clave de Redmine (posponible): con el token vigente, sin refrescarlo.
			key := redmineKeyStep(ctx, api.New(l.server, credentials.CurrentSource{Store: l.credentials(), Server: l.server}), !yes && interactive())

			// 3. Harnesses y confirmación de lo que se va a cambiar.
			reg, env := collectors(), l.collectEnv()
			hs := setup.Detect(reg, env)
			configure := func() ([]string, error) { return setup.Configure(reg, env) }
			if targets := setup.Targets(hs); len(targets) > 0 && !yes && interactive() {
				ok, err := confirmConfig(ctx, targets)
				if err != nil {
					return err
				}
				if !ok {
					configure = nil
				}
			}

			// 4. Servicio y backfill del mes (lo hace el daemon).
			w, err := setup.NewWatcher(ctx, db, daemon.LastPassKey, time.Now())
			if err != nil {
				return err
			}
			res, err := tui.RunSetup(ctx, os.Stdout, tui.SetupDeps{
				ForgeHome: l.home.Root(), Harnesses: hs, Configure: configure,
				InstallService: setupService(l), Watcher: w, Timeout: backfillTimeout,
				RedmineKey: &key,
			})
			if err != nil {
				return err
			}
			if res.Failed {
				return tui.SilentError{Err: errors.New("setup did not finish")}
			}
			e, err := serviceEnv(l.home)
			if err != nil {
				return err
			}
			conf, _ := os.ReadFile("/etc/wsl.conf") // si falta, la orden lo crea
			printSystemdHint(os.Stdout, e, string(conf))
			return nil
		},
	}
	cmd.Flags().BoolVarP(&yes, "yes", "y", false, "configurar los harnesses sin preguntar")
	cmd.Flags().BoolVar(&noBrowser, "no-browser", false, "no abrir el navegador en el login")
	return cmd
}

// printSystemdHint enseña cómo activar systemd en una distro de WSL que no lo tiene.
// wslConf es su /etc/wsl.conf de ahora.
func printSystemdHint(out io.Writer, e service.Env, wslConf string) {
	if e.LacksSystemd() {
		theme.Print(out, "\n"+theme.Detect(out).Text.Render(setup.SystemdHint(wslConf))+"\n")
	}
}

// needsLogin: sin credenciales válidas, sin dispositivo registrado, con la
// sesión o el dispositivo de otro servidor (D217) o con el envío parado, que
// solo forge login reanuda (D216).
func needsLogin(ctx context.Context, l local, db *sql.DB) (bool, error) {
	c, err := l.credentials().Load()
	if errors.Is(err, credentials.ErrNotLoggedIn) || errors.Is(err, credentials.ErrUnreadable) {
		return true, nil
	} else if err != nil {
		return false, err
	}
	reg, err := device.Load(ctx, db)
	if err != nil {
		return false, err
	}
	if reg.ID == "" || c.For(l.server) != nil || (reg.Server != "" && reg.Server != l.server) {
		return true, nil
	}
	blocked, err := queue.ReadBlocked(ctx, db)
	return blocked != nil, err
}

func interactive() bool { return theme.IsTerminal(os.Stdin) && theme.IsTerminal(os.Stdout) }

// confirmConfig pregunta antes de tocar la configuración de los harnesses.
func confirmConfig(ctx context.Context, targets []string) (bool, error) {
	ok := true
	desc := "· " + strings.Join(targets, "\n· ") +
		"\n\nSolo se añade lo de Forge y se guarda una copia (.forge-backup). forge uninstall lo quita."
	err := huh.NewForm(huh.NewGroup(
		huh.NewConfirm().Title("Forge va a configurar:").Description(desc).
			Affirmative("Sí, configurar").Negative("Ahora no").Value(&ok),
	)).WithTheme(huh.ThemeFunc(huh.ThemeBase)).RunWithContext(ctx)
	if errors.Is(err, huh.ErrUserAborted) {
		return false, tui.SilentError{Err: err}
	}
	if err != nil {
		return false, fmt.Errorf("confirm harness configuration: %w", err)
	}
	return ok, nil
}

// setupService instala el servicio y espera al daemon. Con un
// *service.ReceiverError, el daemon está en marcha y setup sigue.
func setupService(l local) func(ctx context.Context) (string, error) {
	return func(ctx context.Context) (string, error) {
		ierr := installService(l)(ctx)
		if ierr != nil && !errors.As(ierr, new(*service.ReceiverError)) {
			return "", ierr
		}
		e, err := serviceEnv(l.home)
		if err != nil {
			return "", err
		}
		st, err := service.Check(ctx, e)
		if err != nil {
			return "", err
		}
		return st.Mechanism, ierr
	}
}

// redmineKeyStep pide la clave de Redmine si falta (08 § Comandos). Un fallo
// inesperado no para setup: el paso queda pendiente con el motivo.
func redmineKeyStep(ctx context.Context, keys setup.KeyAPI, ask bool) setup.KeyOutcome {
	var prompt setup.AskKey
	if ask {
		prompt = askRedmineKey
	}
	out, err := setup.RedmineKey(ctx, keys, prompt)
	switch {
	case errors.Is(err, huh.ErrUserAborted):
		return setup.KeyOutcome{State: setup.KeyPending, Detail: "Pendiente: ejecuta forge setup cuando la tengas."}
	case errors.Is(err, api.ErrUnauthorized), errors.Is(err, credentials.ErrNotLoggedIn):
		return setup.KeyOutcome{State: setup.KeyPending, Detail: "Tu sesión no está al día: ejecuta forge setup otra vez en un minuto."}
	case err != nil:
		return setup.KeyOutcome{State: setup.KeyPending, Detail: "No se pudo comprobar: " + err.Error()}
	}
	return out
}

// askRedmineKey pide la clave sin mostrarla; vacía es «más tarde».
func askRedmineKey(ctx context.Context, problem string) (string, error) {
	desc := "Redmine › Mi cuenta › Clave de acceso a la API. Forge la usa para leer tus proyectos y enviar tus horas.\nDéjala vacía para darla más tarde."
	if problem != "" {
		desc = problem + "\n\n" + desc
	}
	var key string
	err := huh.NewForm(huh.NewGroup(
		huh.NewInput().Title("Clave de Redmine").Description(desc).
			EchoMode(huh.EchoModePassword).Value(&key),
	)).WithTheme(huh.ThemeFunc(huh.ThemeBase)).RunWithContext(ctx)
	if err != nil {
		return "", fmt.Errorf("ask redmine key: %w", err)
	}
	return key, nil
}
