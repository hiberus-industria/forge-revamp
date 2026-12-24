package fake

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fixture"
	"github.com/hiberus-industria/forge/cli/internal/collect/schema"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
)

// FileKind es el tool.kind del harness inventado de ficheros.
const FileKind = "fake_file"

// File lee un harness inventado con esta estructura:
//
//	<Dir>/version            versión del harness ("1.2.0")
//	<Dir>/usage/*.jsonl      una línea por registro; solo cuentan type = "usage"
//
// Formato 1 de una línea de uso:
//
//	{"type":"usage","id":"…","session":"…","at":"RFC 3339","provider":"…","model":"…","in":1,"out":2,"prompt":"…"}
//
// Formato 2 (un cambio de formato del harness): los tokens van en
// "tokens":{"input":1,"output":2}. El parser con Format = 2 entiende los dos.
// "prompt" es contenido: no se lee nunca.
type File struct {
	Dir string
	// Format es la última versión del formato que entiende el parser (1 o 2).
	Format int
	Range  collect.VersionRange
}

// NewFile crea el recolector sobre dir con el parser del formato 1.
func NewFile(dir string) *File {
	return &File{Dir: dir, Format: 1, Range: collect.VersionRange{Min: "1.0.0", Max: "1.9.9"}}
}

// Kind identifica al recolector.
func (f *File) Kind() string { return FileKind }

// Detect lo da por instalado si existe Dir; la versión sale de Dir/version.
func (f *File) Detect(collect.Env) harnesscfg.Detection {
	if _, err := os.Stat(f.Dir); err != nil {
		return harnesscfg.Detection{}
	}
	v, _ := os.ReadFile(filepath.Join(f.Dir, "version"))
	return harnesscfg.Detection{Installed: true, Version: strings.TrimSpace(string(v)), Paths: []string{f.Dir}}
}

// Tested es el rango con fixtures.
func (f *File) Tested() collect.VersionRange { return f.Range }

// Activity mira si algún fichero de uso se modificó después de since (solo metadatos
// del sistema de ficheros).
func (f *File) Activity(_ collect.Env, since time.Time) bool {
	files, _ := f.files()
	for _, p := range files {
		if info, err := os.Stat(p); err == nil && info.ModTime().After(since) {
			return true
		}
	}
	return false
}

func (f *File) usageDir() string { return filepath.Join(f.Dir, "usage") }

func (f *File) files() ([]string, error) {
	files, err := filepath.Glob(filepath.Join(f.usageDir(), "*.jsonl"))
	if err != nil {
		return nil, fmt.Errorf("list usage files: %w", err)
	}
	sort.Strings(files)
	return files, nil
}

// line es la lista blanca de campos (04 § Principios, 7): "prompt" no está.
type line struct {
	Type     string  `json:"type"`
	ID       string  `json:"id"`
	Session  string  `json:"session"`
	At       string  `json:"at"`
	Provider string  `json:"provider"`
	Model    string  `json:"model"`
	In       *int    `json:"in"`
	Out      *int    `json:"out"`
	Tokens   *tokens `json:"tokens"`
}

type tokens struct {
	Input  *int `json:"input"`
	Output *int `json:"output"`
}

// Collect lee las líneas nuevas de cada fichero.
func (f *File) Collect(_ context.Context, env collect.Env, cur collect.Cursor, since time.Time) (collect.Batch, collect.Cursor, error) {
	info, err := os.Stat(f.usageDir())
	if errors.Is(err, fs.ErrNotExist) || (err == nil && !info.IsDir()) {
		// Como una tabla que ya no existe: estructura ausente.
		return collect.Batch{}, cur, collect.FormatError("missing usage directory")
	}
	if err != nil {
		return collect.Batch{}, cur, fmt.Errorf("stat usage directory: %w", err)
	}
	files, err := f.files()
	if err != nil {
		return collect.Batch{}, cur, err
	}
	version := f.Detect(env).Version
	var b collect.Batch
	for _, p := range files {
		fc, err := collect.ReadLines(p, cur.File(p), func(raw []byte) error {
			f.parse(raw, version, since, &b)
			return nil
		})
		if err != nil {
			return collect.Batch{}, cur, err
		}
		cur.SetFile(p, fc)
	}
	cur.KeepFiles(func(p string) bool { _, err := os.Stat(p); return err == nil })
	return b, cur, nil
}

func (f *File) parse(raw []byte, version string, since time.Time, b *collect.Batch) {
	var l line
	if err := json.Unmarshal(raw, &l); err != nil {
		b.Read++
		b.AddMalformed("invalid_json")
		return
	}
	if l.Type != "usage" {
		return
	}
	at, err := time.Parse(time.RFC3339Nano, l.At)
	if err != nil {
		b.Read++
		b.AddMalformed("invalid_timestamp")
		return
	}
	if at.Before(since) {
		return
	}
	b.Read++
	in, out := l.In, l.Out
	if f.Format >= 2 && l.Tokens != nil {
		in, out = l.Tokens.Input, l.Tokens.Output
	}
	if l.ID == "" {
		b.AddMalformed("missing_id")
		return
	}
	if in == nil || out == nil {
		b.AddMalformed("missing_tokens")
		return
	}
	id, err := event.ID(FileKind, l.ID)
	if err != nil {
		b.AddMalformed("invalid_id")
		return
	}
	var v *string
	if version != "" {
		v = &version
	}
	b.Events = append(b.Events, event.UsageEvent{
		Schema:     event.SchemaVersion,
		EventID:    id,
		OccurredAt: at.UTC(),
		Tool:       event.Tool{Kind: FileKind, Version: v},
		ParserRev:  f.Format,
		Session:    event.Session{ExternalID: l.Session},
		Provider:   event.Provider{Raw: l.Provider},
		Model:      event.Model{Raw: l.Model},
		Tokens:     event.Tokens{Input: *in, Output: *out},
		Speed:      "standard",
	})
}

// Schema vuelca la estructura de los ficheros de uso (forge debug schema).
func (f *File) Schema(_ context.Context, _ collect.Env) ([]schema.Source, error) {
	files, err := f.files()
	if err != nil {
		return nil, err
	}
	acc := schema.NewJSONL("usage/*.jsonl", "type")
	for _, p := range files {
		if err := acc.AddFile(p); err != nil {
			return nil, err
		}
	}
	return []schema.Source{acc.Source()}, nil
}

// fixtureRules es lo que sale de cada línea en forge debug fixtures.
var fixtureRules = fixture.Rules{
	Keep:   []string{"type", "at", "provider", "model", "in", "out", "tokens.input", "tokens.output"},
	Pseudo: []string{"id", "session"},
}

// Fixtures copia las líneas de uso anonimizadas a dir.
func (f *File) Fixtures(_ context.Context, _ collect.Env, dir string) ([]string, error) {
	files, err := f.files()
	if err != nil {
		return nil, err
	}
	var out []string
	for i, p := range files {
		var records []map[string]any
		if _, err := collect.ReadLines(p, collect.FileCursor{}, func(raw []byte) error {
			var obj map[string]any
			if json.Unmarshal(raw, &obj) == nil {
				records = append(records, fixtureRules.Project(obj))
			}
			return nil
		}); err != nil {
			return nil, err
		}
		// El nombre del fichero puede llevar datos: se numera.
		dst := filepath.Join(dir, fmt.Sprintf("usage-%03d.jsonl", i+1))
		if err := fixture.WriteJSONL(dst, records); err != nil {
			return nil, err
		}
		out = append(out, dst)
	}
	return out, nil
}
