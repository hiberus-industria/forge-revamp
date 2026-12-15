package claudecode

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func setup(t *testing.T, settings string) (path, prev string) {
	t.Helper()
	dir := t.TempDir()
	path = filepath.Join(dir, ".claude", "settings.json")
	prev = filepath.Join(dir, "forge", "state", "claude-statusline.json")
	if settings != "" {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(settings), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return path, prev
}

func read(t *testing.T, p string) map[string]any {
	t.Helper()
	raw, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("invalid JSON %s: %v\n%s", p, err, raw)
	}
	return out
}

func TestApplyWithoutPreviousAndRemove(t *testing.T) {
	path, prev := setup(t, "{\n  \"model\": \"opus\",\n  \"env\": {\"A\": \"1\"}\n}\n")
	changed, err := Apply(path, prev)
	if err != nil || !changed {
		t.Fatalf("Apply = %v, %v", changed, err)
	}
	s := read(t, path)
	if s["model"] != "opus" {
		t.Fatalf("other keys lost: %v", s)
	}
	sl := s["statusLine"].(map[string]any)
	if sl["type"] != "command" || sl["command"] != Command {
		t.Fatalf("statusLine = %v", sl)
	}
	if _, err := os.Stat(path + ".forge-backup"); err != nil {
		t.Fatalf("no backup: %v", err)
	}
	if ok, _ := Check(path); !ok {
		t.Fatal("Check after Apply")
	}
	if changed, _ := Apply(path, prev); changed {
		t.Fatal("second Apply must not change")
	}
	if cmd, _ := Previous(prev); cmd != "" {
		t.Fatalf("Previous = %q", cmd)
	}
	if changed, err := Remove(path, prev); err != nil || !changed {
		t.Fatalf("Remove = %v, %v", changed, err)
	}
	if _, ok := read(t, path)["statusLine"]; ok {
		t.Fatal("statusLine still there")
	}
	if ok, _ := Check(path); ok {
		t.Fatal("Check after Remove")
	}
}

func TestApplyChainsPreviousAndRestoresIt(t *testing.T) {
	path, prev := setup(t, `{"statusLine": {"type": "command", "command": "~/.claude/mine.sh", "padding": 2}}`)
	if _, err := Apply(path, prev); err != nil {
		t.Fatal(err)
	}
	sl := read(t, path)["statusLine"].(map[string]any)
	if sl["command"] != Command || sl["padding"] != float64(2) {
		t.Fatalf("statusLine = %v", sl)
	}
	cmd, err := Previous(prev)
	if err != nil || cmd != "~/.claude/mine.sh" {
		t.Fatalf("Previous = %q, %v", cmd, err)
	}
	if _, err := Remove(path, prev); err != nil {
		t.Fatal(err)
	}
	sl = read(t, path)["statusLine"].(map[string]any)
	if sl["command"] != "~/.claude/mine.sh" {
		t.Fatalf("not restored: %v", sl)
	}
	if _, err := os.Stat(prev); !os.IsNotExist(err) {
		t.Fatal("previous file kept")
	}
}

func TestApplyWithoutSettingsFile(t *testing.T) {
	path, prev := setup(t, "")
	if _, err := Apply(path, prev); err != nil {
		t.Fatal(err)
	}
	if ok, _ := Check(path); !ok {
		t.Fatal("Check")
	}
}

func TestRemoveLeavesSomeoneElsesStatusline(t *testing.T) {
	path, prev := setup(t, `{"statusLine": {"type": "command", "command": "other"}}`)
	if changed, err := Remove(path, prev); err != nil || changed {
		t.Fatalf("Remove = %v, %v", changed, err)
	}
}

func TestInvalidJSONIsNotTouched(t *testing.T) {
	path, prev := setup(t, `{"statusLine": `)
	if _, err := Apply(path, prev); err == nil {
		t.Fatal("want error")
	}
}

func TestIsForge(t *testing.T) {
	for _, c := range []string{"forge statusline", "/usr/local/bin/forge statusline", `C:\Users\a\forge.exe statusline`, `"C:/Program Files/forge.exe" statusline`} {
		if !IsForge(c) {
			t.Errorf("IsForge(%q) = false", c)
		}
	}
	for _, c := range []string{"", "myforge statusline", "forge status"} {
		if IsForge(c) {
			t.Errorf("IsForge(%q) = true", c)
		}
	}
}
