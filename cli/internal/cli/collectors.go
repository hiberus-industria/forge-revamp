package cli

import (
	"os"
	"runtime"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/claudecode"
	"github.com/hiberus-industria/forge/cli/internal/collect/fake"
	"github.com/hiberus-industria/forge/cli/internal/collect/opencode"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
)

// fakeHarnessEnv añade el harness inventado de ficheros (collect/fake.File)
// sobre esa carpeta. Solo para desarrollo y pruebas a mano de la política de
// D104, de forge resync y de forge debug; no se documenta a las personas.
const fakeHarnessEnv = "FORGE_DEV_FAKE_HARNESS"

// collectors son los recolectores de este CLI. Falta Copilot (P1.5).
func collectors() collect.Registry {
	reg := collect.Registry{claudecode.New(), opencode.New()}
	if dir := os.Getenv(fakeHarnessEnv); dir != "" {
		reg = append(reg, fake.NewFile(dir))
	}
	return reg
}

func (l local) collectEnv() collect.Env {
	home, _ := os.UserHomeDir()
	return collect.Env{
		UserHome: home, ForgeHome: l.home.Root(), GOOS: runtime.GOOS, Getenv: os.Getenv,
		Git: gitctx.NewResolver(home, gitctx.NewSSHResolver().Resolve),
	}
}
