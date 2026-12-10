package cli

import (
	"os"
	"runtime"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fake"
)

// fakeHarnessEnv añade el harness inventado de ficheros (collect/fake.File)
// sobre esa carpeta. Solo para desarrollo y pruebas a mano de la política de
// D104, de forge resync y de forge debug; no se documenta a las personas.
const fakeHarnessEnv = "FORGE_DEV_FAKE_HARNESS"

// collectors son los recolectores de este CLI. Los reales llegan con P1.4b
// (Claude Code), P1.4c (opencode) y P1.5 (Copilot).
func collectors() collect.Registry {
	reg := collect.Registry{}
	if dir := os.Getenv(fakeHarnessEnv); dir != "" {
		reg = append(reg, fake.NewFile(dir))
	}
	return reg
}

func (l local) collectEnv() collect.Env {
	home, _ := os.UserHomeDir()
	return collect.Env{UserHome: home, ForgeHome: l.home.Root(), GOOS: runtime.GOOS, Getenv: os.Getenv}
}
