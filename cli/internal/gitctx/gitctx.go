// Package gitctx resuelve el contexto de trabajo de un consumo a partir de su
// ruta: repositorio canónico desde origin, rama en el momento de la llamada
// desde el reflog y ruta normalizada (04 § ACL de harnesses, D66). Solo lee
// metadatos de git, nunca código.
package gitctx

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"
)

// Context es lo que un recolector necesita para rellenar context del evento.
type Context struct {
	Repo     string // host/owner/name; vacío si no es un repo git con origin
	Path     string // ruta normalizada (~/…)
	PathKind string // posix | windows | wsl
	repo     *Repo  // nil si no es un repo git
}

// BranchAt devuelve la rama del worktree en t ("" = nula, ver Repo.BranchAt).
func (c Context) BranchAt(t time.Time) (string, error) {
	if c.repo == nil {
		return "", nil
	}
	return c.repo.BranchAt(t)
}

// Resolver resuelve rutas con una caché en memoria por ruta.
type Resolver struct {
	home    string
	resolve HostResolver
	ttl     time.Duration
	now     func() time.Time

	mu    sync.Mutex
	cache map[string]cached
}

type cached struct {
	ctx Context
	at  time.Time
}

// NewResolver crea un resolvedor. home es el home del usuario (para
// normalizar rutas); resolve traduce alias SSH (nil = no se traducen).
func NewResolver(home string, resolve HostResolver) *Resolver {
	return &Resolver{home: home, resolve: resolve, ttl: 10 * time.Minute, now: time.Now, cache: map[string]cached{}}
}

// Fresh conserva la configuración y limita la caché a una nueva pasada.
// Un worktree puede desaparecer y recrearse en la misma ruta entre lecturas.
func (r *Resolver) Fresh() *Resolver {
	return NewResolver(r.home, r.resolve)
}

// Resolve devuelve el contexto de una ruta. Si la ruta ya no existe o no es
// un repo, Repo queda vacío y se conserva la ruta normalizada. Solo devuelve
// error ante fallos inesperados de E/S.
func (r *Resolver) Resolve(ctx context.Context, path string) (Context, error) {
	r.mu.Lock()
	if c, ok := r.cache[path]; ok && r.now().Sub(c.at) < r.ttl {
		r.mu.Unlock()
		return c.ctx, nil
	}
	r.mu.Unlock()

	norm, kind := NormalizePath(path, r.home)
	out := Context{Path: norm, PathKind: kind}
	repo, err := Find(path)
	switch {
	case errors.Is(err, ErrNotRepo):
	case err != nil:
		return Context{}, fmt.Errorf("find repo for %s: %w", norm, err)
	default:
		out.repo = &repo
		remote, err := repo.OriginURL()
		switch {
		case err == nil:
			if canonical, err := CanonicalRepo(ctx, remote, r.resolve); err == nil {
				out.Repo = canonical
			}
		case !errors.Is(err, ErrNoOrigin):
			return Context{}, fmt.Errorf("read origin for %s: %w", norm, err)
		}
	}

	r.mu.Lock()
	r.cache[path] = cached{ctx: out, at: r.now()}
	r.mu.Unlock()
	return out, nil
}
