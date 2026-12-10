// Package cli define los comandos de forge (cobra). Los comandos son finos:
// leen flags y entorno, montan las piezas de internal/ y las ejecutan.
package cli

import (
	"context"
	"fmt"
	"os"
	"strings"

	"github.com/spf13/cobra"
)

// DefaultServerURL es el servidor de Forge. FORGE_SERVER_URL lo cambia
// (desarrollo con Aspire); en P1.3b2 también config.toml.
const DefaultServerURL = "https://forge.devhi.com.es"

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
	root.AddCommand(newVersionCmd(version), newDaemonCmd(version))
	return root
}

// Execute ejecuta el CLI y devuelve el código de salida.
func Execute(ctx context.Context, version string) int {
	if err := NewRoot(version).ExecuteContext(ctx); err != nil {
		fmt.Fprintln(os.Stderr, "forge:", err)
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

func serverURL() string {
	if v := strings.TrimSpace(os.Getenv("FORGE_SERVER_URL")); v != "" {
		return v
	}
	return DefaultServerURL
}
