package collect_test

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
)

// waitClockAfter espera a que el reloj del sistema de ficheros pase de la
// última escritura de path: avanza a saltos de unos milisegundos, y dos
// ficheros creados en el mismo salto tienen la misma fecha.
func waitClockAfter(t *testing.T, path string) {
	t.Helper()
	info, err := os.Stat(path)
	must(t, err)
	probe := filepath.Join(t.TempDir(), "clock")
	for {
		must(t, os.WriteFile(probe, []byte("x"), 0o600))
		now, err := os.Stat(probe)
		must(t, err)
		if now.ModTime().After(info.ModTime()) {
			return
		}
		time.Sleep(time.Millisecond)
	}
}

// ext4 da al fichero nuevo el inodo que acaba de liberar el borrado: el inodo
// solo no distingue una BD borrada y vuelta a crear.
func TestFileIdentityChangesWhenFileIsDeletedAndRecreated(t *testing.T) {
	p := filepath.Join(t.TempDir(), "store.db")
	must(t, os.WriteFile(p, []byte("old"), 0o600))
	before, err := collect.FileIdentity(p)
	must(t, err)
	waitClockAfter(t, p)
	must(t, os.Remove(p))
	must(t, os.WriteFile(p, []byte("new"), 0o600))
	after, err := collect.FileIdentity(p)
	must(t, err)
	if before == after {
		t.Fatalf("recreated file keeps the identity %s", after)
	}
}

// Escribir, truncar o renombrar no crea otro fichero: la identidad se mantiene.
func TestFileIdentitySurvivesWritesTruncationAndRename(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "s.jsonl")
	must(t, os.WriteFile(p, []byte("a\n"), 0o600))
	want, err := collect.FileIdentity(p)
	must(t, err)
	waitClockAfter(t, p)
	check := func(step, path string) {
		t.Helper()
		got, err := collect.FileIdentity(path)
		must(t, err)
		if got != want {
			t.Errorf("%s: identity %s, want %s", step, got, want)
		}
	}
	must(t, os.WriteFile(p, []byte("a\nb\n"), 0o600))
	check("write", p)
	must(t, os.Truncate(p, 0))
	check("truncate", p)
	moved := filepath.Join(dir, "moved.jsonl")
	must(t, os.Rename(p, moved))
	check("rename", moved)
}
