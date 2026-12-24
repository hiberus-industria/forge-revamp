package cli

import (
	"context"
	"database/sql"
	"log/slog"
	"os"
	"runtime"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/claudecode"
	"github.com/hiberus-industria/forge/cli/internal/collect/copilotcli"
	"github.com/hiberus-industria/forge/cli/internal/collect/copilotvscode"
	opencodedb "github.com/hiberus-industria/forge/cli/internal/collect/opencode"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
	"github.com/hiberus-industria/forge/cli/internal/service"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// collectors son los recolectores de un CLI sin telemetría. Leen mientras el equipo no pasa
// a ella (internal/activation), y nunca en desarrollo: los ficheros son de quien desarrolla.
func collectors() collect.Registry {
	return collect.Registry{claudecode.New(), opencodedb.New(), copilotcli.New(), copilotvscode.New()}
}

// translators es el ejecutor de los traductores.
func (l local) translators(db *sql.DB, log *slog.Logger) *translate.Runner {
	// El equipo se lee en cada orden: forge setup puede guardar otro opencode con el daemon en
	// marcha.
	run := func(ctx context.Context, env []string, args ...string) ([]byte, error) {
		h, err := l.harness(ctx, db)
		if err != nil {
			return nil, err
		}
		return opencode.Exec(h.Env, h.opencodeBin)(ctx, env, args...)
	}
	return translate.NewRunner(translate.Config{
		DB: db, Dir: l.home.Telemetry(), Env: l.collectEnv().Machine(), Hosts: gitctx.NewSSHResolver().Resolve, Log: log, Tools: translate.Tools(run),
	})
}

func (l local) collectEnv() collect.Env {
	home, _ := os.UserHomeDir()
	exe, _ := service.Executable()
	return collect.Env{
		UserHome: home, ForgeHome: l.home.Root(), ForgeExe: exe, GOOS: runtime.GOOS, Getenv: os.Getenv,
		Git: gitctx.NewResolver(home, gitctx.NewSSHResolver().Resolve),
	}
}
