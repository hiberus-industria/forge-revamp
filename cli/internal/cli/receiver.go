package cli

import (
	"errors"
	"os"
	"os/signal"
	"syscall"

	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/receiver"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/translate/signals"
)

// newReceiverCmd es el receptor de telemetría. Oculto: lo lanza quien tiene el
// puerto (launchd o systemd). Sin openLocal: no lee lo que no necesita, para que
// nada de eso le impida arrancar.
func newReceiverCmd(version string) *cobra.Command {
	var socket string
	cmd := &cobra.Command{
		Use:         "receiver",
		Short:       "Recibe la telemetría de las herramientas de IA (lo lanza el servicio)",
		Hidden:      true,
		Args:        cobra.NoArgs,
		Annotations: map[string]string{noEnsure: "true"},
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, stop := signal.NotifyContext(cmd.Context(), os.Interrupt, syscall.SIGTERM)
			defer stop()
			h, err := home.Default()
			if err != nil {
				return err
			}
			o := receiver.Options{Home: h, Version: version, Socket: receiver.Socket(socket), Tools: signals.Tools()}
			if o.Socket == receiver.Own {
				if o.Port, err = telemetryPort(h); err != nil {
					return err
				}
			}
			// La ruta del binario se fija al arrancar, como en el daemon.
			exe, err := service.Executable()
			if err != nil {
				return err
			}
			err = receiver.Run(ctx, o)
			if errors.Is(err, receiver.ErrRestart) {
				// El relevo depende de quién tiene el puerto. Con launchd y systemd el
				// receptor se re-ejecuta con el descriptor en la mano: mismo proceso, y
				// las conexiones esperan en la cola. Con el guardián de Windows y de WSL
				// sin systemd, que se queda el puerto, basta con salir: lo relanza él.
				return reexec(exe)
			}
			return err
		},
	}
	cmd.Flags().StringVar(&socket, "socket", "", "quién da el puerto ya abierto: launchd o systemd (vacío: lo abre él)")
	return cmd
}

// telemetryPort es el puerto de telemetría de este centro.
func telemetryPort(h home.Home) (int, error) {
	cfg, err := config.Load(h.Config())
	if err != nil {
		return 0, err
	}
	return cfg.TelemetryPort(service.IsWSL()), nil
}
