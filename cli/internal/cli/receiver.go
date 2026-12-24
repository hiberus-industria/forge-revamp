package cli

import (
	"context"
	"errors"
	"io"
	"os"
	"os/signal"
	"syscall"

	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/guard"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/receiver"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/translate/signals"
)

// newReceiverCmd es el receptor de telemetría. Oculto: lo lanza quien tiene el
// puerto (launchd, systemd o el guardián). Sin openLocal: no lee lo que no necesita, para que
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
			// Con config.toml ilegible, quien tiene el puerto ya lo ha abierto: se sigue.
			if o.Port, err = service.TelemetryPort(h); err != nil && o.Socket == receiver.Own {
				return err
			}
			if o.Socket == receiver.Guard {
				o.Ready = guard.SayHello(cmd.OutOrStdout())
				// Sin su guardián no le llega nada, y el siguiente lanza el suyo.
				var gone context.CancelFunc
				ctx, gone = context.WithCancel(ctx)
				defer gone()
				go func() {
					_, _ = io.Copy(io.Discard, os.Stdin)
					gone()
				}()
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
				// las conexiones esperan en la cola. Con el guardián, que se queda el
				// puerto, basta con salir: lo relanza él.
				if o.Socket == receiver.Guard {
					return nil
				}
				return reexec(exe)
			}
			return err
		},
	}
	cmd.Flags().StringVar(&socket, "socket", "", "quién da el puerto ya abierto: launchd, systemd o guard (vacío: lo abre él)")
	return cmd
}
