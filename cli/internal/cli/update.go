package cli

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/control"
	"github.com/hiberus-industria/forge/cli/internal/installreg"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
	"github.com/hiberus-industria/forge/cli/internal/update"
)

// daemonBackTimeout es lo que espera forge update a que el daemon vuelva
// con la versión nueva (el supervisor de Windows tarda hasta ~5 s).
const daemonBackTimeout = 45 * time.Second

func newUpdateCmd(version string) *cobra.Command {
	return &cobra.Command{
		Use:   "update",
		Short: "Actualiza Forge a la última versión",
		Args:  cobra.NoArgs,
		// Lo arranca (o lo reinicia) él mismo al terminar.
		Annotations: map[string]string{noEnsure: "true"},
		RunE: func(cmd *cobra.Command, _ []string) error {
			l, err := openLocal()
			if err != nil {
				return err
			}
			u, err := update.New(l.server, l.home, version, runtime.GOOS, runtime.GOARCH)
			if err != nil {
				return err
			}
			th := theme.Detect(os.Stdout)
			res, err := u.Run(cmd.Context())
			switch {
			case errors.Is(err, update.ErrDevBuild):
				return errors.New("esta es una compilación de desarrollo: instala Forge con el instalador para poder actualizarlo")
			case errors.Is(err, update.ErrBusy):
				return errors.New("ya hay una actualización en curso (quizá la del daemon): espera un minuto y vuelve a probar")
			case errors.Is(err, update.ErrSignature):
				return fmt.Errorf("la versión publicada no lleva una firma válida de Forge; no se ha instalado nada: %w", err)
			case err != nil:
				return fmt.Errorf("no se pudo actualizar; Forge sigue en %s: %w", version, err)
			case !res.Updated:
				theme.Print(os.Stdout, th.Text.Render(theme.IconDone+" Ya tienes la última versión ("+version+")."))
				return nil
			}
			theme.Print(os.Stdout, th.Text.Render(fmt.Sprintf("%s Forge actualizado: %s → %s.", theme.IconDone, res.From, res.To)))
			setInstalledVersion(res.To)

			env, err := service.DefaultEnv(l.home)
			if err != nil {
				return err
			}
			back, err := waitDaemonVersion(cmd.Context(), l, env, res.To, daemonBackTimeout)
			if err != nil {
				return err
			}
			if back {
				theme.Print(os.Stdout, th.Text.Render(theme.IconDone+" El daemon ya corre con "+res.To+"."))
			} else {
				theme.Print(os.Stdout, th.Muted.Render(theme.IconPending+" El daemon arrancará con la versión nueva en el próximo comando forge."))
			}
			return nil
		},
	}
}

// waitDaemonVersion espera a que el daemon corra con version: tras la señal
// de reinicio vuelve solo (re-exec en macOS y Linux, supervisor en
// Windows). Si no corre ningún daemon (no había, o no tenía supervisor), lo
// arranca con --ensure cuando hay sesión iniciada. back = corre con version.
func waitDaemonVersion(ctx context.Context, l local, env service.Env, version string, timeout time.Duration) (back bool, err error) {
	deadline := time.Now().Add(timeout)
	stoppedSince := time.Time{}
	ensured := false
	for {
		running, err := service.Running(env)
		if err != nil {
			return false, err
		}
		if running {
			stoppedSince = time.Time{}
			info, ok, err := control.ReadDaemonInfo(l.home)
			if err == nil && ok {
				if c, cok := collect.CompareVersions(info.Version, version); cok && c == 0 {
					return true, nil
				}
			}
		} else {
			if stoppedSince.IsZero() {
				stoppedSince = time.Now()
			}
			// Unos segundos parado: el supervisor no lo relanza (no hay).
			if !ensured && time.Since(stoppedSince) > 5*time.Second {
				if _, err := os.Stat(l.home.Credentials()); err != nil {
					return false, nil // sin sesión no hay daemon que arrancar
				}
				ensured = true
				if _, err := service.Ensure(ctx, env); err != nil {
					return false, err
				}
			}
		}
		if time.Now().After(deadline) {
			return false, nil
		}
		select {
		case <-ctx.Done():
			return false, fmt.Errorf("wait for the daemon: %w", ctx.Err())
		case <-time.After(250 * time.Millisecond):
		}
	}
}

// setInstalledVersion pone la versión nueva en «Aplicaciones instaladas»
// (Windows, entrada de install.ps1). Si falla, solo se ve una versión vieja
// en esa lista: no es motivo para dar la actualización por fallida.
func setInstalledVersion(version string) {
	exe, err := service.Executable()
	if err != nil {
		return
	}
	_ = installreg.SetVersion(filepath.Dir(exe), version)
}
