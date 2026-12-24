package cli

import (
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/tui/theme"
)

// newServiceCmd es el servicio de usuario del receptor y del daemon. Oculto: lo usarán
// forge setup, doctor y uninstall (P1.6b, P1.7); hasta entonces sirve para
// probarlo a mano.
func newServiceCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:         "service",
		Short:       "Servicio de usuario que mantiene Forge en marcha",
		Hidden:      true,
		Annotations: map[string]string{noEnsure: "true"},
	}
	env := func() (service.Env, error) {
		l, err := openLocal()
		if err != nil {
			return service.Env{}, err
		}
		return service.DefaultEnv(l.home)
	}
	cmd.AddCommand(&cobra.Command{
		Use:   "install",
		Short: "Instala el servicio y arranca Forge",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			e, err := env()
			if err != nil {
				return err
			}
			err = service.Install(cmd.Context(), e)
			if err != nil && !errors.As(err, new(*service.ReceiverError)) {
				return err
			}
			service.WaitRunning(e, 5*time.Second)
			return errors.Join(err, printService(cmd, e))
		},
	}, &cobra.Command{
		Use:   "uninstall",
		Short: "Quita el servicio",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			e, err := env()
			if err != nil {
				return err
			}
			if err := service.Uninstall(cmd.Context(), e); err != nil {
				return err
			}
			return printService(cmd, e)
		},
	}, &cobra.Command{
		Use:   "status",
		Short: "Muestra el estado del servicio",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			e, err := env()
			if err != nil {
				return err
			}
			return printService(cmd, e)
		},
	})
	return cmd
}

func printService(cmd *cobra.Command, e service.Env) error {
	st, err := service.Check(cmd.Context(), e)
	if err != nil {
		return err
	}
	th := theme.Detect(os.Stdout)
	yes := func(b bool, y, n string) string {
		if b {
			return th.Text.Render(theme.IconDone + " " + y)
		}
		return th.Muted.Render(theme.IconPending + " " + n)
	}
	out := fmt.Sprintf("%s\n  Servicio  %s\n  Daemon    %s\n",
		th.Title.Render(st.Mechanism),
		yes(st.Installed, "instalado", "sin instalar"),
		yes(st.Running, "en marcha", "parado"))
	rs, err := service.CheckReceiver(cmd.Context(), e)
	switch {
	case errors.Is(err, service.ErrUnsupported), errors.Is(err, service.ErrNoSystemd):
		out += "  Receptor  " + yes(false, "", "no disponible en este sistema") + "\n"
	case err != nil:
		return err
	default:
		out += "  Receptor  " + yes(rs.Installed, "instalado", "sin instalar") + "\n" +
			"  Puerto    " + yes(rs.Err == nil, fmt.Sprintf("%d, atiende", rs.Port), fmt.Sprintf("%d, no atiende", rs.Port)) + "\n"
	}
	for _, p := range st.Problems {
		out += "  " + th.Error.Render(theme.IconFail+" "+p) + "\n"
	}
	theme.Print(os.Stdout, out)
	return nil
}
