package home

import (
	"os"
	"path/filepath"
	"runtime"
	"sync"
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

func TestEnsureID(t *testing.T) {
	h, other := At(t.TempDir()), At(t.TempDir())
	for _, x := range []Home{h, other} {
		if err := x.Ensure(); err != nil {
			t.Fatal(err)
		}
	}
	// Receptor y daemon pueden pedirlo a la vez la primera vez.
	ids := make([]string, 20)
	var wg sync.WaitGroup
	for i := range ids {
		wg.Go(func() {
			id, err := h.EnsureID()
			if err != nil {
				t.Error(err)
			}
			ids[i] = id
		})
	}
	wg.Wait()
	for _, id := range ids {
		if id != ids[0] || !validID.MatchString(id) {
			t.Fatalf("ids = %v", ids)
		}
	}
	if id, err := other.EnsureID(); err != nil || id == ids[0] {
		t.Fatalf("another home must have another id: %q, %v", id, err)
	}
	// Un id dañado se sustituye: si no, el receptor no arrancaría nunca.
	if err := os.WriteFile(filepath.Join(h.State(), "id"), []byte("roto"), 0o600); err != nil {
		t.Fatal(err)
	}
	id, err := h.EnsureID()
	if err != nil || !validID.MatchString(id) {
		t.Fatalf("id = %q, %v", id, err)
	}
	if again, _ := h.EnsureID(); again != id {
		t.Fatalf("id = %q, then %q", id, again)
	}
	if left, _ := filepath.Glob(filepath.Join(h.State(), ".id-*")); len(left) != 0 {
		t.Fatalf("leftovers: %v", left)
	}
}
