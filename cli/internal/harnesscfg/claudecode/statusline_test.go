package claudecode

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/jsonc"
)

func setup(t *testing.T, settings string) (e harnesscfg.Env, path, prev string) {
	t.Helper()
	dir := t.TempDir()
	e = harnesscfg.Env{UserHome: dir, ForgeHome: filepath.Join(dir, "forge"), ForgeExe: "/opt/bin/forge", GOOS: "linux", Port: 47318, Root: filepath.Join(dir, "root")}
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
	return e, path, prev
}

func values(t *testing.T, p string) map[string]any {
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

func check(e harnesscfg.Env) (bool, error) {
	d, _, err := read(e)
	return err == nil && hasStatusline(d), err
}

// apply deja solo la statusline.
func apply(e harnesscfg.Env) (bool, error) {
	return edit(e, func(d, _ *jsonc.Doc) error { return setStatusline(e, d) })
}

func remove(e harnesscfg.Env) (bool, error) {
	c, err := Tool{}.Remove(context.Background(), e)
	return len(c.Files) > 0, err
}

func TestApplyWithoutPreviousAndRemove(t *testing.T) {
	e, path, prev := setup(t, "{\n  \"model\": \"opus\",\n  \"env\": {\"A\": \"1\"}\n}\n")
	changed, err := apply(e)
	if err != nil || !changed {
		t.Fatalf("Apply = %v, %v", changed, err)
	}
	s := values(t, path)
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
	if ok, _ := check(e); !ok {
		t.Fatal("Check after Apply")
	}
	if changed, _ := apply(e); changed {
		t.Fatal("second Apply must not change")
	}
	if cmd, _ := Previous(prev); cmd != "" {
		t.Fatalf("Previous = %q", cmd)
	}
	if changed, err := remove(e); err != nil || !changed {
		t.Fatalf("Remove = %v, %v", changed, err)
	}
	if _, ok := values(t, path)["statusLine"]; ok {
		t.Fatal("statusLine still there")
	}
	if ok, _ := check(e); ok {
		t.Fatal("Check after Remove")
	}
}

func TestApplyChainsPreviousAndRestoresIt(t *testing.T) {
	e, path, prev := setup(t, `{"statusLine": {"type": "command", "command": "~/.claude/mine.sh", "padding": 2}}`)
	if _, err := apply(e); err != nil {
		t.Fatal(err)
	}
	sl := values(t, path)["statusLine"].(map[string]any)
	if sl["command"] != Command || sl["padding"] != float64(2) {
		t.Fatalf("statusLine = %v", sl)
	}
	cmd, err := Previous(prev)
	if err != nil || cmd != "~/.claude/mine.sh" {
		t.Fatalf("Previous = %q, %v", cmd, err)
	}
	if _, err := remove(e); err != nil {
		t.Fatal(err)
	}
	sl = values(t, path)["statusLine"].(map[string]any)
	if sl["command"] != "~/.claude/mine.sh" {
		t.Fatalf("not restored: %v", sl)
	}
	if _, err := os.Stat(prev); !os.IsNotExist(err) {
		t.Fatal("previous file kept")
	}
}

func TestApplyWithoutSettingsFile(t *testing.T) {
	e, _, _ := setup(t, "")
	if _, err := apply(e); err != nil {
		t.Fatal(err)
	}
	if ok, _ := check(e); !ok {
		t.Fatal("Check")
	}
}

func TestRemoveLeavesSomeoneElsesStatusline(t *testing.T) {
	e, _, _ := setup(t, `{"statusLine": {"type": "command", "command": "other"}}`)
	if changed, err := remove(e); err != nil || changed {
		t.Fatalf("Remove = %v, %v", changed, err)
	}
}

func TestInvalidJSONIsNotTouched(t *testing.T) {
	e, _, _ := setup(t, `{"statusLine": `)
	if _, err := apply(e); err == nil {
		t.Fatal("want error")
	}
}

// Claude Code ignora un fichero así: se dice qué hacer, y --fix no lo promete.
func TestStatuslineFindingWithComments(t *testing.T) {
	e, path, _ := setup(t, "{\n  // mío\n  \"model\": \"opus\",\n}")
	f := StatuslineFinding(e)
	want := "Quita los comentarios y las comas finales de " + path + " (con ellos, Claude Code lo ignora entero) y ejecuta forge doctor --fix"
	if f.Status != harnesscfg.CheckWarn || f.Fixable || f.Fix != want {
		t.Fatalf("finding = %+v", f)
	}
}

// El fichero propio de Forge, roto, no impide desinstalar.
func TestRemoveWithoutThePreviousStatusline(t *testing.T) {
	const mine = `{"statusLine":{"type":"command","command":"mine"},"a":1}`
	for name, content := range map[string]string{"empty": "", "broken": "{"} {
		e, path, prev := setup(t, mine)
		if _, err := (Tool{}).Apply(context.Background(), e); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(prev, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := remove(e); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if got, _ := os.ReadFile(path); string(got) != mine {
			t.Errorf("%s: %s", name, got)
		}
		if _, err := os.Stat(prev); !os.IsNotExist(err) {
			t.Errorf("%s: previous file kept", name)
		}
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
