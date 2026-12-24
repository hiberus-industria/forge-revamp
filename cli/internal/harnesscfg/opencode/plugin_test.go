package opencode

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
)

func check(e harnesscfg.Env) bool { return PluginFinding(e).Status == harnesscfg.CheckOK }

func apply(e harnesscfg.Env) (bool, error) {
	c, err := applyPlugin(e)
	return len(c.Files) > 0, err
}

func remove(e harnesscfg.Env) (bool, error) {
	c, err := removePlugin(e)
	return len(c.Files) > 0, err
}

func TestApplyCheckRemove(t *testing.T) {
	home := t.TempDir()
	e := harnesscfg.Env{UserHome: home, ForgeHome: filepath.Join(home, "forge"), ForgeExe: `C:\Users\Ana "A"\forge.exe`}
	dir := PluginDir(e)
	if check(e) {
		t.Fatal("Check before Apply")
	}
	if changed, err := apply(e); err != nil || !changed {
		t.Fatalf("Apply = %v, %v", changed, err)
	}
	if !check(e) {
		t.Fatal("Check after Apply")
	}
	src, _ := os.ReadFile(filepath.Join(dir, "tui.js"))
	if !strings.Contains(string(src), `const FORGE = "C:\\Users\\Ana \"A\"\\forge.exe"`) {
		t.Fatalf("exe not escaped:\n%s", src)
	}
	if changed, _ := apply(e); changed {
		t.Fatal("second Apply must not change")
	}
	other := e
	other.ForgeExe = "/usr/bin/forge"
	if check(other) {
		t.Fatal("another exe is not up to date")
	}
	if changed, err := remove(e); err != nil || !changed {
		t.Fatalf("Remove = %v, %v", changed, err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("empty plugin dir kept")
	}
}

func TestDoesNotTouchSomeoneElsesPlugin(t *testing.T) {
	home := t.TempDir()
	e := harnesscfg.Env{UserHome: home, ForgeHome: filepath.Join(home, "forge"), ForgeExe: `C:\Users\Ana "A"\forge.exe`}
	dir := PluginDir(e)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "tui.js"), []byte("export default {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := apply(e); err == nil {
		t.Fatal("Apply over a foreign plugin must fail")
	}
	if changed, err := remove(e); err != nil || changed {
		t.Fatalf("Remove = %v, %v", changed, err)
	}
}

// El plugin es JavaScript válido (si hay node en el equipo de desarrollo).
func TestPluginIsValidJavaScript(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not installed")
	}
	p := filepath.Join(t.TempDir(), "tui.mjs")
	if err := os.WriteFile(p, []byte(Source("/usr/bin/forge")), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command(node, "--check", p).CombinedOutput(); err != nil {
		t.Fatalf("node --check: %v\n%s", err, out)
	}
}
