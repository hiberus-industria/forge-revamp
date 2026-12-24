package cli

import (
	"context"
	"io"
	"time"

	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/hook"
	"github.com/hiberus-industria/forge/cli/internal/service"
)

// hookLimit es lo que puede durar forge hook, con lo que tarda en arrancar: la
// herramienta espera a que acabe.
const hookLimit = 1700 * time.Millisecond

// newHookCmd es lo que ejecutan los hooks de las herramientas: forge hook <nombre>, con
// su JSON por la entrada. Oculto. Pase lo que pase sale con 0 y sin escribir nada: lo que
// escribiera lo leería la herramienta. ensure arranca lo que falte de Forge.
func newHookCmd(ensure func(context.Context)) *cobra.Command {
	return &cobra.Command{
		Use:    "hook",
		Short:  "Dice a Forge en qué carpeta trabaja una sesión (lo lanzan los hooks de las herramientas)",
		Hidden: true,
		// Ningún argumento es un error, tampoco uno de otra versión.
		DisableFlagParsing: true,
		// Hace su propio --ensure, con el mismo plazo que lo demás.
		Annotations: map[string]string{noEnsure: "true"},
		RunE: func(cmd *cobra.Command, args []string) error {
			at := time.Now()
			ctx, cancel := context.WithTimeout(cmd.Context(), hookLimit)
			defer cancel()
			done := make(chan struct{})
			go func() {
				defer close(done)
				defer func() { _ = recover() }()
				runHook(ctx, ensure, cmd.InOrStdin(), args, at)
			}()
			select {
			case <-done:
			case <-ctx.Done(): // la entrada no se cierra, o el servicio no contesta
			}
			return nil
		},
	}
}

func runHook(ctx context.Context, ensure func(context.Context), in io.Reader, args []string, at time.Time) {
	if len(args) != 1 {
		return
	}
	n, ok := hook.Read(args[0], in, at)
	if !ok {
		return
	}
	// En WSL sin systemd este arranque es el que abre el puerto: el envío lo espera.
	started := make(chan struct{})
	go func() {
		defer close(started)
		defer func() { _ = recover() }()
		ensure(ctx)
	}()
	if h, err := home.Default(); err == nil {
		if port, err := service.TelemetryPort(h); err == nil {
			_ = hook.Send(ctx, port, n)
		}
	}
	<-started
}
