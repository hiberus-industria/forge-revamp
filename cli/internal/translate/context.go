package translate

import (
	"context"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
)

// Machine es lo que hace falta de este equipo para el contexto de un uso.
type Machine struct {
	UserHome string
	// Git resuelve repo, rama y ruta normalizada de una carpeta. nil = solo la ruta.
	Git GitResolver
}

// GitResolver resuelve el contexto de trabajo de una ruta (gitctx.Resolver).
type GitResolver interface {
	Resolve(ctx context.Context, path string) (gitctx.Context, error)
}

// ResolveContext resuelve repo, rama y ruta normalizada de un directorio de
// trabajo en el instante at. branch es la rama que guarda la fuente ("" si
// no la guarda, o "HEAD"): entonces sale del reflog en ese momento (D66).
// Sin cwd, contexto vacío.
func ResolveContext(ctx context.Context, m Machine, cwd, branch string, at time.Time) event.Context {
	if cwd == "" {
		return event.Context{}
	}
	var gc gitctx.Context
	if m.Git != nil {
		gc, _ = m.Git.Resolve(ctx, cwd)
	}
	if gc.Path == "" {
		gc.Path, gc.PathKind = gitctx.NormalizePath(cwd, m.UserHome)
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
