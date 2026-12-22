package codex

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/event"
)

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func testEnv(home string) collect.Env {
	return collect.Env{Getenv: func(name string) string {
		if name == ConfigDirEnv {
			return home
		}
		return ""
	}}
}

func probes(name string) string {
	return filepath.Join("..", "..", "..", "..", "tools", "harness-probe", "testdata", name)
}

func finished() *Collector {
	return &Collector{now: func() time.Time { return time.Now().Add(24 * time.Hour) }}
}

func gather(t *testing.T, c *Collector, env collect.Env, prev collect.Cursor) ([]event.UsageEvent, collect.Cursor) {
	t.Helper()
	batch, next, err := c.Collect(t.Context(), env, prev, time.Time{})
	must(t, err)
	if batch.MalformedTotal() != 0 || batch.Read != len(batch.Events) {
		t.Fatalf("read %d, events %d, malformed %v", batch.Read, len(batch.Events), batch.Malformed)
	}
	for _, e := range batch.Events {
		e.DeviceID = "0193f2a1-7c4e-7b2a-9d3f-5e6a7b8c9d0e"
		b, err := json.Marshal(e)
		must(t, err)
		must(t, event.ValidateJSON(b))
	}
	// Como en state.db, cada pasada recupera el estado desde JSON.
	raw, err := json.Marshal(next)
	must(t, err)
	var saved collect.Cursor
	must(t, json.Unmarshal(raw, &saved))
	return batch.Events, saved
}

func TestClientRollouts(t *testing.T) {
	c := finished()
	env := testEnv(probes("codex"))
	det := c.Detect(env)
	if !det.Installed || det.Version == "" || !c.Activity(env, time.Time{}) {
		t.Fatal(det)
	}
	events, cur := gather(t, c, env, collect.Cursor{})
	if len(events) != 10 || len(cur.Files) != 6 {
		t.Fatalf("events %d, files %d", len(events), len(cur.Files))
	}
	seen := map[string]bool{}
	var in, out int
	for _, e := range events {
		if e.Tool.Kind != Kind || e.Tool.Version == nil || seen[e.EventID] || e.Session.ParentExternalID != nil {
			t.Fatalf("invalid or duplicate event %+v", e)
		}
		seen[e.EventID] = true
		if e.Session.ExternalID == "thread-6" {
			if e.Provider.Raw != "vscode-proxy" || e.Tokens != (event.Tokens{Input: 3, CacheWrite5M: 36451, Output: 5}) {
				t.Fatal("unexpected Copilot cache breakdown", e)
			}
		} else if e.Provider.Raw != "openai" {
			t.Fatal("unexpected provider", e)
		}
		if e.Session.ExternalID == "thread-5" {
			if e.Model.Raw != "gpt-6-luna" || e.Effort == nil || e.Effort.Value != "low" ||
				e.Tokens != (event.Tokens{Input: 38981, Output: 5}) || e.Initiator != nil {
				t.Fatal("unexpected native VS Code usage", e)
			}
		}
		if e.Session.ExternalID == "thread-1" {
			in += e.Tokens.Input + e.Tokens.CacheRead
			out += e.Tokens.Output + e.Tokens.Reasoning
			if e.Initiator != nil {
				t.Fatal("exec classified as human")
			}
		}
	}
	if in != 54561 || out != 108 {
		t.Fatalf("CLI tokens %d %d", in, out)
	}
	again, _ := gather(t, c, env, cur)
	if len(again) != 0 {
		t.Fatal("repeated read emitted events")
	}
	replay, _ := gather(t, c, env, collect.Cursor{})
	for _, e := range replay {
		delete(seen, e.EventID)
	}
	if len(seen) != 0 {
		t.Fatal("resync changed identity")
	}
}

func TestSemantics(t *testing.T) {
	events, _ := gather(t, finished(), testEnv(probes("codex-semantics")), collect.Cursor{})
	if len(events) != 7 {
		t.Fatalf("events %d", len(events))
	}
	var parent, child, compact, switchModel bool
	for _, e := range events {
		switch e.Session.ExternalID {
		case "anon-1":
			compact = e.Initiator != nil && e.Initiator.Value == "compaction" && e.Effort == nil && e.Model.Raw == "gpt-6.2-sol"
		case "anon-4":
			parent = e.Session.ParentExternalID == nil
		case "anon-9":
			child = e.Session.ParentExternalID != nil && *e.Session.ParentExternalID == "anon-4" && e.Initiator != nil && e.Initiator.Value == "subagent" && e.Effort != nil && e.Effort.Value == "low"
		case "anon-13":
			if e.Tokens == (event.Tokens{Input: 746, CacheRead: 179584, Output: 255, Reasoning: 133}) {
				switchModel = true
			}
		}
	}
	if !parent || !child || !compact || !switchModel {
		t.Fatal("parent, child, compaction, breakdown", parent, child, compact, switchModel)
	}
}

func put(t *testing.T, path string, b []byte) {
	t.Helper()
	must(t, os.MkdirAll(filepath.Dir(path), 0o700))
	must(t, os.WriteFile(path, b, 0o600))
}

func TestLifecycle(t *testing.T) {
	home := t.TempDir()
	paths, err := filepath.Glob(filepath.Join(probes("codex-lifecycle"), "sessions", "*.jsonl"))
	must(t, err)
	for _, path := range paths {
		// La sonda 2B solo retiene totales y directorios. Completar en una
		// copia los campos ajenos a esa prueba, sin inventar datos en producción.
		data, err := os.ReadFile(path)
		must(t, err)
		var lines []string
		for line := range strings.Lines(string(data)) {
			var obj struct {
				Type      string         `json:"type"`
				Payload   map[string]any `json:"payload"`
				Timestamp string         `json:"timestamp,omitempty"`
			}
			must(t, json.Unmarshal([]byte(line), &obj))
			switch obj.Type {
			case "session_meta":
				obj.Payload["model_provider"] = "openai"
			case "token_usage_record":
				obj.Payload["model"] = "test"
				u := obj.Payload["usage"].(map[string]any)
				u["input_tokens"] = u["total_tokens"]
				u["output_tokens"] = 0
			}
			raw, err := json.Marshal(obj)
			must(t, err)
			lines = append(lines, string(raw))
		}
		put(t, filepath.Join(home, "sessions", filepath.Base(path)), []byte(strings.Join(lines, "\n")+"\n"))
	}
	c := finished()
	env := testEnv(home)
	events, cur := gather(t, c, env, collect.Cursor{})
	sum := 0
	for _, e := range events {
		if e.Session.ParentExternalID != nil {
			t.Fatal("fork treated as child")
		}
		sum += e.Tokens.Input
		id, err := event.ID(Kind, "t12")
		must(t, err)
		if e.EventID == id && (e.Context.Path == nil || *e.Context.Path != "/test/b") {
			t.Fatal("edited turn lost cwd")
		}
	}
	if len(cur.Files) != 8 || len(events) != 19 || sum != 323252 {
		t.Fatalf("files %d, events %d, total %d", len(cur.Files), len(events), sum)
	}
	if len(c.Diagnose(t.Context(), env)) != 0 {
		t.Fatal("unexpected missing parent")
	}
	must(t, os.Remove(filepath.Join(home, "sessions", "rollout-legacy.jsonl")))
	findings := c.Diagnose(t.Context(), env)
	if len(findings) != 1 || findings[0].Code != "missing_original" {
		t.Fatal(findings)
	}
	remaining, _ := gather(t, c, env, collect.Cursor{})
	if len(remaining) >= len(events) {
		t.Fatal("recovered copies with rewritten dates")
	}
}
