package collect

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
)

// ResolveContext resuelve repo, rama y ruta normalizada de un directorio de
// trabajo en el instante at. branch es la rama que guarda la fuente ("" si
// no la guarda, o "HEAD"): entonces sale del reflog en ese momento (D66).
// Sin cwd, contexto vacío.
func ResolveContext(ctx context.Context, env Env, cwd, branch string, at time.Time) event.Context {
	if cwd == "" {
		return event.Context{}
	}
	var gc gitctx.Context
	if env.Git != nil {
		gc, _ = env.Git.Resolve(ctx, cwd)
	}
	if gc.Path == "" {
		gc.Path, gc.PathKind = gitctx.NormalizePath(cwd, env.UserHome)
	}
	out := event.Context{Path: strPtr(gc.Path), Repo: strPtr(gc.Repo)}
	if gc.PathKind != "" {
		out.PathKind = event.NewPathKind(gc.PathKind)
	}
	if branch == "" || branch == "HEAD" {
		branch, _ = gc.BranchAt(at)
	}
	out.Branch = strPtr(branch)
	return out
}

func strPtr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// FileIdentity es la identidad de un fichero (dispositivo, inodo y fecha de
// creación, o volumen e índice en Windows): distingue un fichero recreado con el mismo nombre, como
// una base de datos que el harness borra y vuelve a crear.
func FileIdentity(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", fmt.Errorf("open source file: %w", err)
	}
	defer func() { _ = f.Close() }()
	return OpenFileIdentity(f)
}

// OpenFileIdentity consulta el descriptor ya abierto, incluso si el nombre se
// ha movido o sustituido desde entonces.
func OpenFileIdentity(f *os.File) (string, error) {
	info, err := f.Stat()
	if err != nil {
		return "", fmt.Errorf("stat source file: %w", err)
	}
	return fileID(f, info)
}
