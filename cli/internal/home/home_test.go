package home

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestEnsureCreatesLayoutAndKeepsConfig(t *testing.T) {
	h := At(filepath.Join(t.TempDir(), DirName))
	if err := h.Ensure(); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{filepath.Join(h.Telemetry(), "vscode"), h.Logs(), h.Diagnostics(), h.State(), filepath.Join(h.Root(), "README.md"), h.Config()} {
		if _, err := os.Stat(p); err != nil {
			t.Errorf("missing %s: %v", p, err)
		}
	}
	if runtime.GOOS != "windows" {
		fi, _ := os.Stat(h.State())
		if fi.Mode().Perm() != 0o700 {
			t.Errorf("state perms = %v, want 0700", fi.Mode().Perm())
		}
	}
	// Idempotente: no pisa config.toml.
	if err := os.WriteFile(h.Config(), []byte("x = 1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := h.Ensure(); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(h.Config()); string(b) != "x = 1\n" {
		t.Errorf("config.toml overwritten: %q", b)
	}
}
