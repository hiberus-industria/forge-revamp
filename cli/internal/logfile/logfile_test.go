package logfile

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestRotatesDailyAndKeepsSevenDays(t *testing.T) {
	dir := t.TempDir()
	w := New(dir, "daemon")
	day := time.Date(2026, 12, 1, 10, 0, 0, 0, time.Local)
	w.now = func() time.Time { return day }
	// Un fichero de otro nombre no se toca.
	if err := os.WriteFile(filepath.Join(dir, "supervisor-2026-11-01.log"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 10; i++ {
		if _, err := w.Write([]byte("line\n")); err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte("line\n")); err != nil {
			t.Fatal(err)
		}
		day = day.AddDate(0, 0, 1)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	got, _ := filepath.Glob(filepath.Join(dir, "daemon-*.log"))
	if len(got) != Keep {
		t.Fatalf("files = %v, want %d", got, Keep)
	}
	if filepath.Base(got[0]) != "daemon-2026-12-04.log" || filepath.Base(got[Keep-1]) != "daemon-2026-12-10.log" {
		t.Fatalf("kept = %v", got)
	}
	b, _ := os.ReadFile(got[Keep-1])
	if string(b) != "line\nline\n" {
		t.Fatalf("content = %q", b)
	}
	if _, err := os.Stat(filepath.Join(dir, "supervisor-2026-11-01.log")); err != nil {
		t.Fatal("other log names must be kept")
	}
}
