package cli

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/tools"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
	"github.com/hiberus-industria/forge/cli/internal/uninstall"
)

func newUninstallCmd() *cobra.Command {
	var purge, yes bool
	cmd := &cobra.Command{
		Use:   "uninstall",
		Short: "Quita Forge de este equipo (conserva ~/forge salvo con --purge)",
		Long: "Para Forge y quita el servicio, la configuración que Forge puso en los harnesses\n" +
			"(las copias de seguridad se quedan) y los binarios. Conserva ~/forge (lo pendiente de\n" +
			"enviar, los cursores y la sesión) para reinstalar sin perder nada; --purge lo borra también.",
		Args:        cobra.NoArgs,
		Annotations: map[string]string{noEnsure: "true"},
		RunE: func(cmd *cobra.Command, _ []string) error {
			l, err := openLocal()
			if err != nil {
				return err
			}
			harness, err := l.harnessEnv()
			if err != nil {
				return err
			}
			opencodeRun := opencode.Installed()
			th := theme.Detect(os.Stdout)
			if !yes {
				ok, err := confirm(uninstallQuestion(cmd.Context(), opencode.Tool{Run: opencodeRun}, harness, purge))
				if err != nil {
					return err
				}
				if !ok {
					theme.Print(os.Stdout, th.Muted.Render("No se ha desinstalado nada."))
					return nil
				}
			}
			env, err := service.DefaultEnv(l.home)
			if err != nil {
				return err
			}
			if purge {
				// La sesión se cierra también en Keycloak (si hay red).
				if c, err := l.credentials().Load(); err == nil {
					revoke(cmd.Context(), c)
				} else if !errors.Is(err, credentials.ErrNotLoggedIn) {
					fmt.Fprintln(os.Stderr, "forge: credenciales ilegibles, se borran con la carpeta:", err)
				}
			}
			r, err := uninstall.Run(cmd.Context(), uninstall.Options{
				Service: env, GOOS: runtime.GOOS, Purge: purge, StopTimeout: 40 * time.Second,
				Tools: tools.All(opencodeRun), Harness: harness,
			})
			theme.Print(os.Stdout, uninstallSummary(th, l.home.Root(), purge, r))
			if err != nil {
				return fmt.Errorf("la desinstalación no se completó: %w", err)
			}
			return nil
		},
	}
	cmd.Flags().BoolVar(&purge, "purge", false, "borra también ~/forge (lo pendiente de enviar se pierde)")
	cmd.Flags().BoolVarP(&yes, "yes", "y", false, "no pide confirmación")
	return cmd
}

// uninstallQuestion es lo que se pregunta antes de desinstalar, con lo que se va a perder.
func uninstallQuestion(ctx context.Context, oc opencode.Tool, e harnesscfg.Env, purge bool) string {
	q := "¿Quitar Forge de este equipo? Se conserva " + e.ForgeHome + ". [s/N] "
	if purge {
		q = "¿Quitar Forge de este equipo y borrar " + e.ForgeHome + "? Lo que aún no se haya enviado se pierde. [s/N] "
	}
	// Si a opencode no se le puede preguntar, no hay nada que avisar.
	if cuts, _ := oc.Interrupts(ctx, e); cuts {
		q = "opencode está respondiendo: quitar la telemetría de Forge corta la respuesta.\n" + q
	}
	return q
}

// confirm pide un «s» por el terminal. Sin terminal hace falta --yes.
func confirm(question string) (bool, error) {
	if !theme.IsTerminal(os.Stdin) || !theme.IsTerminal(os.Stdout) {
		return false, errors.New("sin terminal no se pide confirmación: usa forge uninstall --yes")
	}
	fmt.Print(question)
	line, err := bufio.NewReader(os.Stdin).ReadString('\n')
	if err != nil && line == "" {
		return false, nil
	}
	a := strings.ToLower(strings.TrimSpace(line))
	return a == "s" || a == "si" || a == "sí" || a == "y" || a == "yes", nil
}

// uninstallSummary es lo que se ha hecho y lo que queda.
func uninstallSummary(th theme.Theme, root string, purge bool, r uninstall.Report) string {
	var b strings.Builder
	line := func(s string) { b.WriteString(th.Text.Render(theme.IconDone+" "+s) + "\n") }
	if r.StillRunning {
		b.WriteString(th.Error.Render(theme.IconFail+" Forge no se ha parado del todo: cierra a mano sus procesos (o cierra la sesión).") + "\n")
	} else {
		line("Forge parado y servicio quitado.")
	}
	for _, p := range r.Changed {
		line("Configuración de Forge quitada de " + p + " (la copia de seguridad se queda).")
	}
	for _, m := range r.ByHand {
		b.WriteString(th.Error.Render(theme.IconFail+" Queda algo de Forge en "+m.Path+": "+m.Undo+".") + "\n")
	}
	for _, p := range r.Removed {
		line("Borrado " + p + ".")
	}
	if r.Registry.PathEntry {
		line("Carpeta de Forge quitada del PATH del usuario.")
	}
	if r.Registry.App {
		line("Forge quitado de «Aplicaciones instaladas».")
	}
	for _, p := range r.Leftover {
		b.WriteString(th.Muted.Render(theme.IconPending+" "+filepath.Base(p)+" sigue en uso: borra la carpeta "+filepath.Dir(p)+" cuando termine este comando.") + "\n")
	}
	switch {
	case r.Purged:
		line("Borrado " + root + ".")
	case !purge:
		b.WriteString(th.Muted.Render("Se conserva "+root+" para reinstalar sin perder nada; forge uninstall --purge lo borraría.") + "\n")
	}
	return strings.TrimSuffix(b.String(), "\n")
}
