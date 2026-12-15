package opencode

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestApplyCheckRemove(t *testing.T) {
	dir := PluginDir(t.TempDir())
	exe := `C:\Users\Ana "A"\forge.exe`
	if Check(dir, exe) {
		t.Fatal("Check before Apply")
	}
	if changed, err := Apply(dir, exe); err != nil || !changed {
		t.Fatalf("Apply = %v, %v", changed, err)
	}
	if !Check(dir, exe) {
		t.Fatal("Check after Apply")
	}
	src, _ := os.ReadFile(filepath.Join(dir, "tui.js"))
	if !strings.Contains(string(src), `const FORGE = "C:\\Users\\Ana \"A\"\\forge.exe"`) {
		t.Fatalf("exe not escaped:\n%s", src)
	}
	if changed, _ := Apply(dir, exe); changed {
		t.Fatal("second Apply must not change")
	}
	if Check(dir, "/usr/bin/forge") {
		t.Fatal("another exe is not up to date")
	}
	if changed, err := Remove(dir); err != nil || !changed {
		t.Fatalf("Remove = %v, %v", changed, err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("empty plugin dir kept")
	}
}

func TestDoesNotTouchSomeoneElsesPlugin(t *testing.T) {
	dir := PluginDir(t.TempDir())
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "tui.js"), []byte("export default {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Apply(dir, "forge"); err == nil {
		t.Fatal("Apply over a foreign plugin must fail")
	}
	if changed, err := Remove(dir); err != nil || changed {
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
