// Package cli define los comandos de forge (cobra). Los comandos son finos:
// leen flags y entorno, montan las piezas de internal/ y las ejecutan.
package cli

import (
	"context"
	"errors"
	"fmt"
	"os"

	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/config"
	"github.com/hiberus-industria/forge/cli/internal/credentials"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/tui"
)

// NewRoot construye el comando raíz.
func NewRoot(version string) *cobra.Command {
	root := &cobra.Command{
		Use:           "forge",
		Short:         "Forge: observabilidad del gasto en IA",
		SilenceUsage:  true,
		SilenceErrors: true,
		Version:       version,
	}
	root.SetVersionTemplate("forge {{.Version}}\n")
	root.AddCommand(newVersionCmd(version), newLoginCmd(), newLogoutCmd(), newStatusCmd(), newDaemonCmd(version),
		newResyncCmd(), newDebugCmd())
	return root
}

// Execute ejecuta el CLI y devuelve el código de salida.
func Execute(ctx context.Context, version string) int {
	if err := NewRoot(version).ExecuteContext(ctx); err != nil {
		// La UI ya explicó el error: solo el código de salida.
		if !errors.As(err, new(tui.SilentError)) {
			fmt.Fprintln(os.Stderr, "forge:", err)
		}
		return 1
	}
	return 0
}

func newVersionCmd(version string) *cobra.Command {
	return &cobra.Command{
		Use:   "version",
		Short: "Muestra la versión",
		Args:  cobra.NoArgs,
		Run: func(cmd *cobra.Command, _ []string) {
			cmd.Println("forge", version)
		},
	}
}

// local es el centro Forge, su configuración y el servidor resuelto.
type local struct {
	home   home.Home
	cfg    config.Config
	server string
}

func openLocal() (local, error) {
	h, err := home.Default()
	if err != nil {
		return local{}, err
	}
	if err := h.Ensure(); err != nil {
		return local{}, err
	}
	cfg, err := config.Load(h.Config())
	if err != nil {
		return local{}, err
	}
	return local{home: h, cfg: cfg, server: cfg.ResolveServerURL()}, nil
}

func (l local) credentials() credentials.Store {
	return credentials.NewStore(l.home.Credentials(), l.home.CredentialsLock())
}
