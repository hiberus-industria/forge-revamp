// Package claudecode traduce los transcripts locales de Claude Code a
// UsageEvent v1 (04 § Claude Code, D57, D60, D89, D107, D111).
//
// Fuentes, por sesión y en este orden (el principal antes que los de
// subagents/, para que el initiator de una respuesta copiada sea estable):
//
//	<config>/projects/<cwd-codificado>/<sesión>.jsonl
//	<config>/projects/<cwd-codificado>/<sesión>/subagents/agent-*.jsonl
//	<config>/projects/<cwd-codificado>/<sesión>/subagents/model-calls/calls.jsonl.record
//
// <config> es $CLAUDE_CONFIG_DIR o ~/.claude. Solo se leen los tipos de línea
// y campos de una lista blanca (principio 7, D4): ver lines.go.
package claudecode

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
)

// Kind es el tool.kind de Claude Code.
const Kind = "claude_code"

// ParserRev es la revisión del parser (D56): se sube si una corrección cambia
// lo que se emite para las mismas líneas.
const ParserRev = 1

// ConfigDirEnv cambia la carpeta de configuración de Claude Code.
const ConfigDirEnv = "CLAUDE_CONFIG_DIR"

// tested es el rango de versiones de los fixtures de testdata/ (D104).
var tested = collect.VersionRange{Min: "2.1.336", Max: "2.1.341"}

// Collector lee los transcripts de Claude Code.
type Collector struct {
	Range collect.VersionRange
}

// New crea el recolector con el rango probado.
func New() *Collector { return &Collector{Range: tested} }

// Kind identifica al recolector.
func (c *Collector) Kind() string { return Kind }

// Tested es el rango con fixtures.
func (c *Collector) Tested() collect.VersionRange { return c.Range }

func configDir(env collect.Env) string {
	if d := env.Env(ConfigDirEnv); d != "" {
		return d
	}
	return filepath.Join(env.UserHome, ".claude")
}

func projectsDir(env collect.Env) string { return filepath.Join(configDir(env), "projects") }

// Detect lo da por instalado si existe la carpeta de transcripts. La versión
// es la del transcript escrito más recientemente (lo que lee el recolector),
// sin lanzar el binario.
func (c *Collector) Detect(env collect.Env) harnesscfg.Detection {
	dir := projectsDir(env)
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		return harnesscfg.Detection{}
	}
	det := harnesscfg.Detection{Installed: true, Paths: []string{dir}}
	sessions, err := listSessions(dir)
	if err != nil {
		return det
	}
	var newest string
	var newestAt time.Time
	for _, s := range sessions {
		if info, err := os.Stat(s.main); err == nil && info.ModTime().After(newestAt) {
			newest, newestAt = s.main, info.ModTime()
		}
	}
	if newest != "" {
		det.Version = lastVersion(newest)
	}
	return det
}

// Activity mira si algún transcript ha crecido desde since (solo la fecha de
// modificación, sin abrir nada).
func (c *Collector) Activity(env collect.Env, since time.Time) bool {
	sessions, err := listSessions(projectsDir(env))
	if err != nil {
		return false
	}
	for _, s := range sessions {
		for _, p := range s.files() {
			if info, err := os.Stat(p); err == nil && info.ModTime().After(since) {
				return true
			}
		}
	}
	return false
}

// session son los ficheros de una sesión.
type session struct {
	project   string   // carpeta projects/<cwd-codificado>
	id        string   // id de la sesión (nombre de sus ficheros)
	main      string   // <sesión>.jsonl (puede no existir si solo hay subagentes)
	subagents []string // subagents/agent-*.jsonl, ordenados
	calls     string   // subagents/model-calls/calls.jsonl.record, "" si no hay
}

func (s session) files() []string {
	out := make([]string, 0, len(s.subagents)+2)
	if s.main != "" {
		out = append(out, s.main)
	}
	out = append(out, s.subagents...)
	if s.calls != "" {
		out = append(out, s.calls)
	}
	return out
}

// listSessions recorre projects/<cwd>/ y agrupa los ficheros por sesión.
func listSessions(dir string) ([]session, error) {
	projects, err := os.ReadDir(dir)
	if err != nil {
		return nil, fmt.Errorf("list claude projects: %w", err)
	}
	var out []session
	for _, p := range projects {
		if !p.IsDir() {
			continue
		}
		pdir := filepath.Join(dir, p.Name())
		entries, err := os.ReadDir(pdir)
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				continue // borrado mientras se lista
			}
			return nil, fmt.Errorf("list claude project: %w", err)
		}
		ids := map[string]bool{}
		for _, e := range entries {
			name := e.Name()
			switch {
			case !e.IsDir() && strings.HasSuffix(name, ".jsonl"):
				ids[strings.TrimSuffix(name, ".jsonl")] = true
			case e.IsDir():
				ids[name] = true
			}
		}
		for id := range ids {
			s := session{project: pdir, id: id}
			if p := filepath.Join(pdir, id+".jsonl"); isFile(p) {
				s.main = p
			}
			sub := filepath.Join(pdir, id, "subagents")
			agents, _ := filepath.Glob(filepath.Join(sub, "agent-*.jsonl"))
			sort.Strings(agents)
			s.subagents = agents
			if p := filepath.Join(sub, "model-calls", "calls.jsonl.record"); isFile(p) {
				s.calls = p
			}
			if len(s.files()) > 0 {
				out = append(out, s)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].project != out[j].project {
			return out[i].project < out[j].project
		}
		return out[i].id < out[j].id
	})
	return out, nil
}

func isFile(p string) bool {
	info, err := os.Stat(p)
	return err == nil && info.Mode().IsRegular()
}

// Collect lee las líneas nuevas de cada sesión: principal, subagentes y
// llamadas internas.
func (c *Collector) Collect(ctx context.Context, env collect.Env, cur collect.Cursor, since time.Time) (collect.Batch, collect.Cursor, error) {
	dir := projectsDir(env)
	if info, err := os.Stat(dir); errors.Is(err, fs.ErrNotExist) || (err == nil && !info.IsDir()) {
		return collect.Batch{}, cur, collect.FormatError("missing projects directory")
	} else if err != nil {
		return collect.Batch{}, cur, fmt.Errorf("stat claude projects: %w", err)
	}
	sessions, err := listSessions(dir)
	if err != nil {
		return collect.Batch{}, cur, err
	}
	t := newTranslator(ctx, env, since)
	for _, s := range sessions {
		if err := ctx.Err(); err != nil {
			return collect.Batch{}, cur, fmt.Errorf("collect claude sessions: %w", err)
		}
		if s.main != "" {
			if err := t.read(&cur, s.main, &mainParser{t: t}); err != nil {
				return collect.Batch{}, cur, err
			}
		}
		for _, p := range s.subagents {
			if err := t.read(&cur, p, &subagentParser{t: t}); err != nil {
				return collect.Batch{}, cur, err
			}
		}
		if s.calls != "" {
			if err := t.read(&cur, s.calls, &callsParser{t: t}); err != nil {
				return collect.Batch{}, cur, err
			}
		}
	}
	cur.KeepFiles(isFile)
	return t.batch, cur, nil
}

func (t *translator) read(cur *collect.Cursor, path string, p collect.LineParser) error {
	fc, err := collect.ReadLinesWith(path, cur.File(path), p)
	if errors.Is(err, fs.ErrNotExist) {
		return nil // borrado entre el listado y la lectura (cleanupPeriodDays)
	}
	if err != nil {
		return err
	}
	cur.SetFile(path, fc)
	return nil
}
