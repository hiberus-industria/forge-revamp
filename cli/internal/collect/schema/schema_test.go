package schema_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	_ "modernc.org/sqlite"

	"github.com/hiberus-industria/forge/cli/internal/collect/schema"
)

// values recoge todos los valores escalares (y claves no estructurales) de
// las líneas, salvo el discriminador de tipo de línea.
func values(t *testing.T, path string) []string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	var walk func(v any)
	walk = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			for k, c := range x {
				if schema.SafeName(k) != k {
					out = append(out, k)
				}
				if k == "type" {
					continue
				}
				walk(c)
			}
		case []any:
			for _, c := range x {
				walk(c)
			}
		case string:
			out = append(out, x)
		case json.Number:
			out = append(out, x.String())
		}
	}
	for _, l := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		d := json.NewDecoder(strings.NewReader(l))
		d.UseNumber()
		var v any
		if d.Decode(&v) == nil {
			walk(v)
		}
	}
	return out
}

func TestJSONLSchemaHasNoValues(t *testing.T) {
	fixture := filepath.Join("testdata", "sample.jsonl")
	acc := schema.NewJSONL("usage/*.jsonl", "type")
	if err := acc.AddFile(fixture); err != nil {
		t.Fatal(err)
	}
	out, err := json.Marshal(schema.Report{Tool: "fake_file", GeneratedAt: reportTime, Sources: []schema.Source{acc.Source()}})
	if err != nil {
		t.Fatal(err)
	}
	dump := string(out)
	for _, v := range values(t, fixture) {
		if len(v) >= 3 && strings.Contains(dump, v) {
			t.Errorf("schema dump contains a value: %q", v)
		}
	}
	for _, want := range []string{`"type":"usage"`, `"path":"tokens.input"`, `"path":"files.\u003ckey\u003e.lines"`, `"type":"\u003cvalue\u003e"`, `"invalid":1`} {
		if !strings.Contains(dump, want) {
			t.Errorf("schema dump lacks %s:\n%s", want, dump)
		}
	}
}

func TestSQLiteSchemaHasTablesColumnsAndJSONKeysOnly(t *testing.T) {
	path := filepath.Join(t.TempDir(), "h.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`CREATE TABLE message (id TEXT PRIMARY KEY, time_created INTEGER, data TEXT)`,
		`INSERT INTO message VALUES ('msg_secret_1', 1765360000, '{"role":"assistant","tokens":{"input":42},"text":"top secret prompt"}')`,
		`INSERT INTO message VALUES ('msg_secret_2', 1765360001, 'not json')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	_ = db.Close()

	src, err := schema.SQLite(context.Background(), path, "opencode*.db", map[string][]string{"message": {"data"}})
	if err != nil {
		t.Fatal(err)
	}
	out, _ := json.Marshal(src)
	dump := string(out)
	for _, v := range []string{"msg_secret", "1765360000", "assistant", "42", "top secret", "not json"} {
		if strings.Contains(dump, v) {
			t.Errorf("dump contains value %q", v)
		}
	}
	for _, want := range []string{`"name":"message"`, `"rows":2`, `"name":"time_created","type":"INTEGER"`, `"path":"data.tokens.input"`, `"types":["invalid","object"]`} {
		if !strings.Contains(dump, want) {
			t.Errorf("dump lacks %s:\n%s", want, dump)
		}
	}
}

func TestSafeName(t *testing.T) {
	for in, want := range map[string]string{
		"input_tokens":                         "input_tokens",
		"ephemeral_5m_input_tokens":            "ephemeral_5m_input_tokens",
		"/home/ana/dev/repo":                   "<key>",
		"8f1c2d3e-4b5a-6c7d-8e9f-0a1b2c3d4e5f": "<key>",
		"msg_01AbCdEf23456789":                 "<key>",
		"hola mundo":                           "<key>",
	} {
		if got := schema.SafeName(in); got != want {
			t.Errorf("SafeName(%q) = %q, want %q", in, got, want)
		}
	}
}

// reportTime es la fecha fija de los informes de esquema de los tests: con
// time.Now() la búsqueda de valores fallaba si la hora contenía sus dígitos.
var reportTime = time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
