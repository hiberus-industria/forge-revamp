package fake_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fake"
	"github.com/hiberus-industria/forge/cli/internal/collect/schema"
)

// secrets son valores de los fixtures que nunca pueden salir.
var secrets = []string{"refactoriza", "y ahora los tests", "respuesta privada", "/home/ana", "msg_7f3a9c", "8f1c2d3e", "claude-sonnet", "1234", "830"}

func TestDebugSchemaOverFixturesHasNoValues(t *testing.T) {
	col := fake.NewFile(filepath.Join("testdata", "harness"))
	sources, err := col.Schema(context.Background(), collect.Env{})
	if err != nil {
		t.Fatal(err)
	}
	path, err := schema.Write(t.TempDir(), schema.Report{Tool: col.Kind(), HarnessVersion: "1.2.0", GeneratedAt: reportTime, Sources: sources})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(path)
	dump := string(raw)
	for _, s := range secrets {
		if strings.Contains(dump, s) {
			t.Errorf("schema contains %q", s)
		}
	}
	if !strings.Contains(dump, `"path": "prompt"`) || !strings.Contains(dump, `"records": 3`) {
		t.Errorf("schema lacks the structure:\n%s", dump)
	}
}

func TestFixturesDropContentAndPseudonymizeIDs(t *testing.T) {
	col := fake.NewFile(filepath.Join("testdata", "harness"))
	files, err := col.Fixtures(context.Background(), collect.Env{}, t.TempDir())
	if err != nil || len(files) != 1 {
		t.Fatalf("files %v, err %v", files, err)
	}
	raw, _ := os.ReadFile(files[0])
	for _, s := range []string{"refactoriza", "respuesta privada", "/home/ana", "msg_7f3a9c", "8f1c2d3e", "session-ana"} {
		if strings.Contains(string(raw)+files[0], s) {
			t.Errorf("fixture leaks %q", s)
		}
	}
	// Las muestras siguen sirviendo al parser: mismos tokens.
	dir := t.TempDir()
	_ = os.MkdirAll(filepath.Join(dir, "usage"), 0o755)
	_ = os.WriteFile(filepath.Join(dir, "usage", "a.jsonl"), raw, 0o644)
	p := fake.NewFile(dir)
	p.Format = 2
	b, _, err := p.Collect(context.Background(), collect.Env{}, collect.Cursor{}, time.Time{})
	if err != nil || len(b.Events) != 2 || b.Events[0].Tokens.Input != 1234 {
		out, _ := json.Marshal(b)
		t.Fatalf("fixture not parseable: %v %s", err, out)
	}
}

// reportTime es la fecha fija de los informes de esquema de los tests: con
// time.Now() la búsqueda de valores fallaba si la hora contenía sus dígitos.
var reportTime = time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
