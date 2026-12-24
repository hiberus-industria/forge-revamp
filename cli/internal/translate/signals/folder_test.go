package signals

import (
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/journal"
)

func TestFolder(t *testing.T) {
	at := time.Date(2026, 12, 24, 9, 0, 0, 0, time.UTC)
	good := Notice{Hook: "SubagentStart", Session: "s", Agent: "a", Folder: "/home/dev/a\x00b", At: at}
	got, ok := Folder(Tools(), good)
	want := journal.Line{Kind: journal.Folder, Source: "claude_code", Name: "SubagentStart", Start: at, Attrs: map[string]any{"session": "s", "agent": "a", "cwd": "/home/dev/ab"}}
	if !ok || !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, %v", got, ok)
	}
	for name, change := range map[string]func(*Notice){
		"unknown hook": func(n *Notice) { n.Hook = "Stop" },
		"no hook":      func(n *Notice) { n.Hook = "" },
		"no session":   func(n *Notice) { n.Session = "" },
		"no folder":    func(n *Notice) { n.Folder = "" },
		"no time":      func(n *Notice) { n.At = time.Time{} },
		"a long text":  func(n *Notice) { n.Agent = strings.Repeat("a", maxText+1) },
	} {
		n := good
		change(&n)
		if l, ok := Folder(Tools(), n); ok {
			t.Errorf("%s: %+v", name, l)
		}
	}
}

// Los que reciben texto de la persona, y uno solo por nombre.
func TestForbiddenHooks(t *testing.T) {
	seen := map[string]bool{}
	for _, tool := range Tools() {
		for _, h := range tool.Hooks {
			if slices.Contains([]string{"UserPromptSubmit", "sessionStart", "subagentStop", "preCompact"}, h) || seen[h] {
				t.Errorf("%s: %s", tool.Source, h)
			}
			seen[h] = true
		}
	}
	if len(seen) < 3 {
		t.Errorf("hooks = %v", seen)
	}
}
