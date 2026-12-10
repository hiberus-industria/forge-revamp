// Package schema vuelca la estructura de una fuente local sin ningún valor
// (forge debug schema, D4, D104): tipos de línea, claves JSON con su tipo y
// recuento, tablas y columnas de SQLite. La persona revisa el fichero y lo
// adjunta a la incidencia; nada se envía.
//
// Reglas para que no se cuele ningún dato:
//   - de un valor solo se guarda su tipo (string, number, bool, null, object, array);
//   - una clave JSON que no parece un identificador (rutas, ids, textos) se
//     sustituye por "<key>";
//   - el discriminador de tipo de línea solo se conserva si es un
//     identificador corto; si no, "<value>";
//   - las fuentes se nombran con una etiqueta del recolector, no con su ruta.
package schema

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"
)

// Report es el volcado de un recolector.
type Report struct {
	Tool           string    `json:"tool"`
	HarnessVersion string    `json:"harnessVersion,omitempty"`
	GeneratedAt    time.Time `json:"generatedAt"`
	Sources        []Source  `json:"sources"`
}

// Source es la estructura de una fuente (un patrón de ficheros o una base).
type Source struct {
	// Label nombra la fuente sin rutas de la persona (p. ej. "projects/*/*.jsonl").
	Label   string `json:"label"`
	Kind    string `json:"kind"` // jsonl | sqlite
	Files   int    `json:"files,omitempty"`
	Records int    `json:"records"`
	// Invalid son las líneas que no son un objeto JSON.
	Invalid     int          `json:"invalid,omitempty"`
	RecordTypes []RecordType `json:"recordTypes,omitempty"`
	Tables      []Table      `json:"tables,omitempty"`
}

// RecordType son las claves de un tipo de línea.
type RecordType struct {
	Type   string  `json:"type"`
	Count  int     `json:"count"`
	Fields []Field `json:"fields"`
}

// Field es una ruta JSON con los tipos vistos y cuántas veces aparece.
type Field struct {
	Path  string   `json:"path"`
	Types []string `json:"types"`
	Count int      `json:"count"`
}

// Table es una tabla de SQLite.
type Table struct {
	Name    string   `json:"name"`
	Rows    int      `json:"rows"`
	Columns []Column `json:"columns"`
	// JSON son las claves de las columnas JSON pedidas (ruta "columna.clave").
	JSON []Field `json:"json,omitempty"`
}

// Column es una columna con su tipo declarado.
type Column struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

var (
	identRe = regexp.MustCompile(`^[A-Za-z_$@][A-Za-z0-9_$@-]{0,63}$`)
	hexRe   = regexp.MustCompile(`(?i)^[0-9a-f-]{12,}$`)
)

// SafeName devuelve name si parece un identificador de estructura y "<key>"
// si podría ser un dato (ruta, id, texto).
func SafeName(name string) string {
	if !identRe.MatchString(name) || hexRe.MatchString(name) || looksLikeID(name) {
		return "<key>"
	}
	return name
}

// looksLikeID detecta ids con prefijo (msg_01AbC…, toolu_…): largos y con
// varias cifras.
func looksLikeID(s string) bool {
	digits := 0
	for _, r := range s {
		if r >= '0' && r <= '9' {
			digits++
		}
	}
	return digits >= 4 && len(s) >= 16
}

// shape acumula rutas JSON.
type shape map[string]*fieldAcc

type fieldAcc struct {
	types map[string]bool
	count int
}

func (s shape) add(path, typ string) {
	f := s[path]
	if f == nil {
		f = &fieldAcc{types: map[string]bool{}}
		s[path] = f
	}
	f.types[typ] = true
	f.count++
}

// walk recorre un valor JSON decodificado y anota rutas y tipos.
func (s shape) walk(prefix string, v any) {
	switch x := v.(type) {
	case map[string]any:
		if prefix != "" {
			s.add(prefix, "object")
		}
		for k, child := range x {
			p := SafeName(k)
			if prefix != "" {
				p = prefix + "." + p
			}
			s.walk(p, child)
		}
	case []any:
		s.add(prefix, "array")
		for _, child := range x {
			s.walk(prefix+"[]", child)
		}
	case string:
		s.add(prefix, "string")
	case json.Number:
		s.add(prefix, "number")
	case bool:
		s.add(prefix, "bool")
	case nil:
		s.add(prefix, "null")
	}
}

func (s shape) fields() []Field {
	out := make([]Field, 0, len(s))
	for p, f := range s {
		types := make([]string, 0, len(f.types))
		for t := range f.types {
			types = append(types, t)
		}
		sort.Strings(types)
		out = append(out, Field{Path: p, Types: types, Count: f.count})
	}
	slices.SortFunc(out, func(a, b Field) int { return strings.Compare(a.Path, b.Path) })
	return out
}

func decode(raw []byte) (any, error) {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	var v any
	if err := d.Decode(&v); err != nil {
		return nil, fmt.Errorf("decode json: %w", err)
	}
	return v, nil
}

// JSONL acumula la estructura de ficheros JSONL.
type JSONL struct {
	label, discriminator string
	files, records       int
	invalid              int
	types                map[string]*typeAcc
}

type typeAcc struct {
	count int
	shape shape
}

// NewJSONL crea un acumulador. discriminator es la clave que da el tipo de
// línea (p. ej. "type"); vacío agrupa todas las líneas juntas.
func NewJSONL(label, discriminator string) *JSONL {
	return &JSONL{label: label, discriminator: discriminator, types: map[string]*typeAcc{}}
}

// AddFile lee todas las líneas de un fichero.
func (j *JSONL) AddFile(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return fmt.Errorf("open source file: %w", err)
	}
	defer func() { _ = f.Close() }()
	j.files++
	r := bufio.NewReaderSize(f, 64*1024)
	for {
		line, err := r.ReadBytes('\n')
		if len(bytes.TrimSpace(line)) > 0 {
			j.AddLine(line)
		}
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("read source file: %w", err)
		}
	}
}

// AddLine anota una línea.
func (j *JSONL) AddLine(line []byte) {
	j.records++
	v, err := decode(line)
	obj, ok := v.(map[string]any)
	if err != nil || !ok {
		j.invalid++
		return
	}
	typ := "*"
	if j.discriminator != "" {
		typ = "(none)"
		if raw, present := obj[j.discriminator]; present {
			typ = "<value>"
			if s, isStr := raw.(string); isStr && SafeName(s) == s {
				typ = s
			}
		}
	}
	t := j.types[typ]
	if t == nil {
		t = &typeAcc{shape: shape{}}
		j.types[typ] = t
	}
	t.count++
	t.shape.walk("", obj)
}

// Source devuelve lo acumulado.
func (j *JSONL) Source() Source {
	s := Source{Label: j.label, Kind: "jsonl", Files: j.files, Records: j.records, Invalid: j.invalid}
	for typ, t := range j.types {
		s.RecordTypes = append(s.RecordTypes, RecordType{Type: typ, Count: t.count, Fields: t.shape.fields()})
	}
	slices.SortFunc(s.RecordTypes, func(a, b RecordType) int { return strings.Compare(a.Type, b.Type) })
	return s
}

// Write guarda el informe en dir como schema-<tool>-<fecha>.json y devuelve
// la ruta.
func Write(dir string, r Report) (string, error) {
	raw, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return "", fmt.Errorf("encode schema report: %w", err)
	}
	name := fmt.Sprintf("schema-%s-%s.json", r.Tool, r.GeneratedAt.UTC().Format("20060102T150405Z"))
	path := filepath.Join(dir, name)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("create %s: %w", dir, err)
	}
	if err := os.WriteFile(path, append(raw, '\n'), 0o600); err != nil {
		return "", fmt.Errorf("write schema report: %w", err)
	}
	return path, nil
}
