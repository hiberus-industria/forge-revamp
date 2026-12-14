// Package codex traduce a UsageEvent v1 los rollouts locales de Desktop,
// CLI, la extensión oficial y el chat nativo de VS Code (04 § Codex).
package codex

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
)

const (
	// Kind es común a las interfaces que comparten los rollouts de Codex.
	Kind = "codex"
	// ParserRev identifica la traducción aplicada (D56).
	ParserRev = 2
	// ConfigDirEnv permite cambiar la raíz de Codex.
	ConfigDirEnv = "CODEX_HOME"
	staleAfter   = 30 * time.Minute
)

// Collector lee únicamente los historiales locales.
type Collector struct{ now func() time.Time }

// New crea el recolector de Codex.
func New() *Collector { return &Collector{now: time.Now} }

// Kind identifica el recolector.
func (*Collector) Kind() string { return Kind }

// Tested devuelve las versiones cubiertas por las sondas.
func (*Collector) Tested() collect.VersionRange {
	return collect.VersionRange{Min: "0.162.0-alpha.17.2", Max: "0.177.4"}
}

func directories(env collect.Env) []string {
	home := env.Env(ConfigDirEnv)
	if home == "" {
		home = filepath.Join(env.UserHome, ".codex")
	}
	return []string{filepath.Join(home, "sessions"), filepath.Join(home, "archived_sessions")}
}

func walk(env collect.Env, visit func(string, fs.DirEntry) error) error {
	for _, root := range directories(env) {
		err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if path == root && errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			if err != nil {
				return err
			}
			name := d.Name()
			if d.Type().IsRegular() && strings.HasPrefix(name, "rollout-") && (strings.HasSuffix(name, ".jsonl") || strings.HasSuffix(name, ".jsonl.zst")) {
				return visit(path, d)
			}
			return nil
		})
		if err != nil {
			return fmt.Errorf("list Codex rollouts: %w", err)
		}
	}
	return nil
}

func latest(env collect.Env) (string, time.Time) {
	var newest string
	var modified time.Time
	_ = walk(env, func(path string, d fs.DirEntry) error {
		if info, err := d.Info(); err == nil && info.ModTime().After(modified) {
			modified = info.ModTime()
			newest = path
		}
		return nil
	})
	return newest, modified
}

// Detect obtiene la versión de la cabecera más reciente sin arrancar Codex.
func (*Collector) Detect(env collect.Env) collect.Detection {
	var det collect.Detection
	for _, dir := range directories(env) {
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			det.Installed = true
			det.Paths = append(det.Paths, dir)
		}
	}
	if path, _ := latest(env); path != "" {
		h, _ := readHeader(context.Background(), path)
		det.Version = h.Version
	}
	return det
}

func readHeader(ctx context.Context, path string) (header, error) {
	r, err := openRollout(path)
	if err != nil {
		return header{}, err
	}
	defer r.close()
	var h header
	done := errors.New("header read")
	_, err = r.read(ctx, 0, func(line []byte) error {
		rec, _ := decode(line)
		if v, ok := rec.Payload.(*header); ok {
			h = *v
		}
		return done
	})
	if errors.Is(err, done) {
		err = nil
	}
	return h, err
}

// Activity se basa exclusivamente en las fechas de modificación.
func (*Collector) Activity(env collect.Env, since time.Time) bool {
	_, modified := latest(env)
	return modified.After(since)
}

// Collect conserva el cursor original ante cualquier fallo de lectura. El
// ejecutor confirma juntos el nuevo cursor y los eventos de todos los archivos.
func (c *Collector) Collect(ctx context.Context, env collect.Env, cur collect.Cursor, since time.Time) (collect.Batch, collect.Cursor, error) {
	if git, ok := env.Git.(*gitctx.Resolver); ok {
		env.Git = git.Fresh()
	}
	run := &pass{ctx: ctx, env: env, since: since, seen: make(map[string]bool)}
	// Archivar cambia la ruta pero mantiene el nombre. Verificar siempre la
	// identidad del descriptor antes de reutilizar la posición.
	byName := make(map[string]collect.FileCursor, len(cur.Files))
	for path, fc := range cur.Files {
		byName[filepath.Base(path)] = fc
	}
	var next collect.Cursor
	now := c.now()
	err := walk(env, func(path string, d fs.DirEntry) error {
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("collect Codex: %w", err)
		}
		prev, ok := cur.Files[path]
		if !ok {
			prev = byName[d.Name()]
		}
		fc, err := run.scan(path, prev, now)
		if err != nil {
			return err
		}
		next.SetFile(path, fc)
		byName[d.Name()] = fc
		return nil
	})
	if err != nil {
		return collect.Batch{}, cur, err
	}
	if err := ctx.Err(); err != nil {
		return collect.Batch{}, cur, fmt.Errorf("collect Codex: %w", err)
	}
	return run.batch, next, nil
}

func (s *pass) scan(path string, prev collect.FileCursor, now time.Time) (collect.FileCursor, error) {
	r, err := openRollout(path)
	if err != nil {
		return prev, err
	}
	defer r.close()
	fc, err := r.cursor(prev)
	if err != nil {
		return prev, err
	}
	p := parser{pass: s}
	if len(fc.State) > 0 {
		if err := json.Unmarshal(fc.State, &p.state); err != nil {
			return prev, fmt.Errorf("restore Codex cursor: %w", err)
		}
		for _, t := range p.Turns {
			for _, pending := range t.Pending {
				s.seen[pending.ID] = true
			}
		}
	}
	fc.Offset, err = r.read(s.ctx, fc.Offset, p.line)
	if err != nil {
		return prev, err
	}
	if r.compressed || now.Sub(r.modified) >= staleAfter {
		for id := range p.Turns {
			p.finish(id)
		}
	}
	fc.State, err = json.Marshal(p.state)
	if err != nil {
		return prev, fmt.Errorf("save Codex cursor: %w", err)
	}
	return fc, nil
}
