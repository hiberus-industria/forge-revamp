package cli

import (
	"context"
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/tui"
)

// noEnsure marca (en Annotations) los comandos que no arrancan el daemon
// antes de ejecutarse.
const noEnsure = "forge.noEnsure"

// NoEnsureEnv desactiva el --ensure automático (pruebas).
const NoEnsureEnv = "FORGE_NO_ENSURE"

// autoEnsure es la segunda red de 08 § Daemon: cualquier comando forge
// (incluida la statusline) arranca el daemon si no corre. Barato (un intento
// de lock) y silencioso: nunca hace fallar al comando. No actúa:
//   - en comandos marcados con noEnsure (daemon, service, login…);
//   - sin sesión iniciada (un daemon sin credenciales no puede enviar);
//   - con FORGE_HOME (desarrollo: el daemon lo lanza Aspire) o FORGE_NO_ENSURE.
func autoEnsure(cmd *cobra.Command) {
	for c := cmd; c != nil; c = c.Parent() {
		if c.Annotations[noEnsure] != "" {
			return
		}
	}
	ctx, cancel := context.WithTimeout(cmd.Context(), 5*time.Second)
	defer cancel()
	quietEnsure(ctx)
}

// quietEnsure arranca lo que falte, sin salida ni error.
func quietEnsure(ctx context.Context) {
	if os.Getenv(home.DevEnv) != "" || os.Getenv(NoEnsureEnv) != "" {
		return
	}
	h, err := home.Default()
	if err != nil {
		return
	}
	if _, err := os.Stat(h.Credentials()); err != nil {
		return
	}
	env, err := service.DefaultEnv(h)
	if err != nil {
		return
	}
	_, _ = service.Ensure(ctx, env)
}

// exitCode es un error con un código de salida propio.
type exitCode struct {
	code int
	err  error
}

func (e exitCode) Error() string { return e.err.Error() }
func (e exitCode) Unwrap() error { return e.err }

// exitStatus traduce el error de un comando a su código de salida e imprime
// el mensaje si la UI no lo mostró ya.
func exitStatus(err error) int {
	if err == nil {
		return 0
	}
	if !errors.As(err, new(tui.SilentError)) {
		fmt.Fprintln(os.Stderr, "forge:", err)
	}
	var ec exitCode
	if errors.As(err, &ec) {
		return ec.code
	}
	return 1
}
