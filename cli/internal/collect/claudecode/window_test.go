package claudecode

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestContextWindowFromStatusline(t *testing.T) {
	forge := t.TempDir()
	if err := SaveWindow(forge, "abc-123", Window{Size: 1_000_000, Model: "claude-opus-5-5[1m]"}); err != nil {
		t.Fatal(err)
	}
	// Ids que no son un nombre de fichero se ignoran.
	if err := SaveWindow(forge, "../evil", Window{Size: 5, Model: "x"}); err != nil {
		t.Fatal(err)
	}
	ws, err := windows(forge, time.Now())
	if err != nil || len(ws) != 1 {
		t.Fatalf("windows = %v, %v", ws, err)
	}
	if got := contextLimitFor(ws, "abc-123", "claude-opus-5-5"); got == nil || *got != 1_000_000 {
		t.Fatalf("same model = %v", got)
	}
	if got := contextLimitFor(ws, "abc-123", "claude-haiku-5-5"); got != nil {
		t.Fatal("a subagent with another model must not use the session window")
	}
	if got := contextLimitFor(ws, "other", "claude-opus-5-5"); got != nil {
		t.Fatal("unknown session")
	}
	// Una sesión sin uso en un mes se olvida.
	old := time.Now().Add(-31 * 24 * time.Hour)
	if err := os.Chtimes(filepath.Join(windowsDir(forge), "abc-123.json"), old, old); err != nil {
		t.Fatal(err)
	}
	if ws, _ := windows(forge, time.Now()); len(ws) != 0 {
		t.Fatalf("old window kept: %v", ws)
	}
}
