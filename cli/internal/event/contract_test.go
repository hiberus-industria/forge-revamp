package event_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
)

const contractsDir = "../../../contracts"

type schemaNode struct {
	Required   []string              `json:"required"`
	Properties map[string]schemaNode `json:"properties"`
}

func loadSchema(t *testing.T) schemaNode {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(contractsDir, "usage-event.v1.schema.json"))
	if err != nil {
		t.Fatalf("read schema: %v", err)
	}
	var s schemaNode
	if err := json.Unmarshal(raw, &s); err != nil {
		t.Fatalf("parse schema: %v", err)
	}
	return s
}

func examples(t *testing.T, kind string) map[string][]byte {
	t.Helper()
	dir := filepath.Join(contractsDir, "examples", kind)
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read %s: %v", dir, err)
	}
	out := map[string][]byte{}
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			t.Fatalf("read %s: %v", e.Name(), err)
		}
		out[e.Name()] = raw
	}
	if len(out) == 0 {
		t.Fatalf("no examples in %s", dir)
	}
	return out
}

// normalize deja lo que el contrato declara: sin campos desconocidos (D112) y
// sin opcionales a null (ausente y null significan lo mismo).
func normalize(v any, node schemaNode) any {
	m, ok := v.(map[string]any)
	if !ok || node.Properties == nil {
		return v
	}
	out := map[string]any{}
	for key, child := range node.Properties {
		val, present := m[key]
		if !present || (val == nil && !slices.Contains(node.Required, key)) {
			continue
		}
		out[key] = normalize(val, child)
	}
	return out
}

func asMap(t *testing.T, raw []byte) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	return m
}

// La embebida es una copia de la fuente de verdad: si difieren, falta `make gen`.
func TestEmbeddedSchemaIsUpToDate(t *testing.T) {
	src, err := os.ReadFile(filepath.Join(contractsDir, "usage-event.v1.schema.json"))
	if err != nil {
		t.Fatal(err)
	}
	embedded, err := os.ReadFile("usage-event.v1.schema.json")
	if err != nil {
		t.Fatal(err)
	}
	if string(src) != string(embedded) {
		t.Fatal("cli/internal/event/usage-event.v1.schema.json is stale: run `make gen`")
	}
}

func TestValidExamples(t *testing.T) {
	schema := loadSchema(t)
	for name, raw := range examples(t, "valid") {
		t.Run(name, func(t *testing.T) {
			if err := event.ValidateJSON(raw); err != nil {
				t.Fatalf("schema rejects a valid example: %v", err)
			}

			var ev event.UsageEvent
			if err := json.Unmarshal(raw, &ev); err != nil {
				t.Fatalf("generated type rejects a valid example: %v", err)
			}
			if err := ev.Validate(); err != nil {
				t.Fatalf("re-serialized event does not validate: %v", err)
			}

			out, err := json.Marshal(ev)
			if err != nil {
				t.Fatalf("marshal: %v", err)
			}
			want := asMap(t, raw)
			got := asMap(t, out)

			// occurredAt se compara como instante: time.Time no conserva el texto exacto.
			wantAt, _ := time.Parse(time.RFC3339Nano, want["occurredAt"].(string))
			gotAt, _ := time.Parse(time.RFC3339Nano, got["occurredAt"].(string))
			if !wantAt.Equal(gotAt) {
				t.Errorf("occurredAt = %v, want %v", gotAt, wantAt)
			}
			delete(want, "occurredAt")
			delete(got, "occurredAt")

			if w, g := normalize(want, schema), normalize(got, schema); !reflect.DeepEqual(w, g) {
				t.Errorf("round trip loses data\nwant %#v\ngot  %#v", w, g)
			}
		})
	}
}

func TestInvalidExamples(t *testing.T) {
	for name, raw := range examples(t, "invalid") {
		t.Run(name, func(t *testing.T) {
			if err := event.ValidateJSON(raw); err == nil {
				t.Fatal("schema accepts an invalid example")
			}
		})
	}
}

func TestUnknownFieldsAreIgnored(t *testing.T) {
	raw := examples(t, "valid")["unknown-fields.json"]
	if raw == nil {
		t.Fatal("missing unknown-fields.json")
	}
	var ev event.UsageEvent
	if err := json.Unmarshal(raw, &ev); err != nil {
		t.Fatalf("unknown fields must be ignored (D112): %v", err)
	}
	out, _ := json.Marshal(ev)
	if strings.Contains(string(out), "futureField") {
		t.Error("unknown field survived the round trip")
	}
}

func TestBuildEventFromCode(t *testing.T) {
	id, err := event.ID("claude_code", "sess", "line")
	if err != nil {
		t.Fatal(err)
	}
	repo, path := "github.com/hiberus-i50/vw-picking", "~/dev/vw-picking"
	ev := event.UsageEvent{
		Schema:     event.SchemaVersion,
		EventID:    id,
		OccurredAt: time.Date(2026, 12, 4, 10, 31, 22, 0, time.UTC),
		DeviceID:   "0193f2a1-7c4e-7b2a-9d3f-5e6a7b8c9d0e",
		Tool:       event.Tool{Kind: "claude_code"},
		ParserRev:  1,
		Session:    event.Session{ExternalID: "sess"},
		Provider:   event.Provider{Raw: "anthropic"},
		Model:      event.Model{Raw: "claude-sonnet-5-5"},
		Speed:      event.UsageEventSpeedStandard,
		Context: event.Context{
			Repo:     &repo,
			Path:     &path,
			PathKind: event.NewPathKind("posix"),
		},
		Initiator: event.NewInitiator("user"),
		Effort:    event.NewEffort("high"),
	}
	if err := ev.Validate(); err != nil {
		t.Fatalf("event built in code does not validate: %v", err)
	}
	// Por valor (no puntero) también debe serializar los enums como cadenas.
	out, err := json.Marshal(*ev.Context.PathKind)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), `"posix"`) {
		t.Errorf("pathKind marshalled as %s", out)
	}

	ev.Initiator = event.NewInitiator("sub-agent")
	if err := ev.Validate(); err == nil {
		t.Error("non-normalized initiator must not validate")
	}
}
