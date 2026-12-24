package cli

import (
	"github.com/spf13/cobra"

	"github.com/hiberus-industria/forge/cli/internal/guard"
	"github.com/hiberus-industria/forge/cli/internal/service"
)

// newGuardCmd es el guardián del puerto en WSL sin systemd; en Windows es
// forge-daemon.exe. Oculto: lo lanza --ensure.
func newGuardCmd(version string) *cobra.Command {
	return &cobra.Command{
		Use:         "guard",
		Short:       "Guarda el puerto de telemetría y mantiene Forge en marcha (lo lanza --ensure)",
		Hidden:      true,
		Args:        cobra.NoArgs,
		Annotations: map[string]string{noEnsure: "true"},
		RunE: func(cmd *cobra.Command, _ []string) error {
			// La ruta se fija al arrancar, como en el daemon.
			exe, err := service.Executable()
			if err != nil {
				return err
			}
			return guard.Main(cmd.Context(), version, exe, exe, service.GuardCommand)
		},
	}
}
