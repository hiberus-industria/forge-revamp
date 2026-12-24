package cli

import (
	"database/sql"
	"log/slog"
	"os"
	"runtime"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/claudecode"
	"github.com/hiberus-industria/forge/cli/internal/collect/copilotcli"
	"github.com/hiberus-industria/forge/cli/internal/collect/copilotvscode"
	"github.com/hiberus-industria/forge/cli/internal/collect/fake"
	"github.com/hiberus-industria/forge/cli/internal/collect/opencode"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
	"github.com/hiberus-industria/forge/cli/internal/home"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// fakeHarnessEnv añade el harness inventado de ficheros (collect/fake.File)
// sobre esa carpeta. Solo para desarrollo y pruebas a mano de la política de
// D104, de forge resync y de forge debug; no se documenta a las personas.
const fakeHarnessEnv = "FORGE_DEV_FAKE_HARNESS"

// collectors son los recolectores de este CLI.
func collectors() collect.Registry {
	reg := collect.Registry{claudecode.New(), opencode.New(), copilotcli.New(), copilotvscode.New()}
	if dir := os.Getenv(fakeHarnessEnv); dir != "" {
		reg = append(reg, fake.NewFile(dir))
	}
	return reg
}

// translating dice si el daemon traduce el diario de señales en lugar de ejecutar los
// recolectores: solo en desarrollo (FORGE_HOME) hasta que Forge active la telemetría de
// las herramientas en los equipos (P4.3b).
func translating() bool { return os.Getenv(home.DevEnv) != "" }

// translators es el ejecutor de los traductores, o nil si toca a los recolectores.
func (l local) translators(db *sql.DB, log *slog.Logger) *translate.Runner {
	if !translating() {
		return nil
	}
	return translate.NewRunner(translate.Config{DB: db, Dir: l.home.Telemetry(), Env: l.collectEnv().Machine(), Hosts: gitctx.NewSSHResolver().Resolve, Log: log, Tools: translate.Tools()})
}

func (l local) collectEnv() collect.Env {
	home, _ := os.UserHomeDir()
	exe, _ := service.Executable()
	return collect.Env{
		UserHome: home, ForgeHome: l.home.Root(), ForgeExe: exe, GOOS: runtime.GOOS, Getenv: os.Getenv,
		Git: gitctx.NewResolver(home, gitctx.NewSSHResolver().Resolve),
	}
}
