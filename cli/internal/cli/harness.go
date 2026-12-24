package cli

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"runtime"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/userenv"
	"github.com/hiberus-industria/forge/cli/internal/service"
)

// harnessEnv es lo que hace falta de este equipo para tocar la configuración de sus
// herramientas.
func (l local) harnessEnv() (harnesscfg.Env, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return harnesscfg.Env{}, fmt.Errorf("resolve user home: %w", err)
	}
	exe, err := service.Executable()
	if err != nil {
		return harnesscfg.Env{}, err
	}
	wsl := service.IsWSL()
	return harnesscfg.Env{
		UserHome: home, ForgeHome: l.home.Root(), ForgeExe: exe, GOOS: runtime.GOOS, WSL: wsl, Port: l.cfg.TelemetryPort(wsl),
		Getenv: os.Getenv, UserEnv: userenv.New(),
		Run: func(ctx context.Context, name string, args ...string) ([]byte, error) {
			return exec.CommandContext(ctx, name, args...).Output()
		},
	}, nil
}
