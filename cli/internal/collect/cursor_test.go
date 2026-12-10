package collect_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
)

func readAll(t *testing.T, path string, fc collect.FileCursor) ([]string, collect.FileCursor) {
	t.Helper()
	var got []string
	next, err := collect.ReadLines(path, fc, func(l []byte) error {
		got = append(got, string(l))
		return nil
	})
	must(t, err)
	return got, next
}

func TestReadLinesStopsAtLastNewlineAndResumes(t *testing.T) {
	p := filepath.Join(t.TempDir(), "s.jsonl")
	must(t, os.WriteFile(p, []byte("a\r\nb\nc-partial"), 0o644))
	got, fc := readAll(t, p, collect.FileCursor{})
	if len(got) != 2 || got[0] != "a" || got[1] != "b" || fc.Offset != 5 {
		t.Fatalf("got %q, cursor %+v", got, fc)
	}
	f, err := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0)
	must(t, err)
	_, _ = f.WriteString("\nd\n")
	must(t, f.Close())
	got, _ = readAll(t, p, fc)
	if len(got) != 2 || got[0] != "c-partial" || got[1] != "d" {
		t.Fatalf("resume got %q", got)
	}
}

func TestReadLinesRereadsShrunkOrReplacedFile(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "s.jsonl")
	must(t, os.WriteFile(p, []byte("a\nb\nc\n"), 0o644))
	_, fc := readAll(t, p, collect.FileCursor{})

	// Encoge (truncado y reescrito más corto).
	must(t, os.WriteFile(p, []byte("x\n"), 0o644))
	if got, _ := readAll(t, p, fc); len(got) != 1 || got[0] != "x" {
		t.Fatalf("shrunk file: %q", got)
	}

	// Otro fichero con el mismo nombre y más largo: cambia la identidad.
	_, fc = readAll(t, p, collect.FileCursor{})
	other := filepath.Join(dir, "other")
	must(t, os.WriteFile(other, []byte("1\n2\n3\n4\n"), 0o644))
	must(t, os.Rename(other, p))
	if got, _ := readAll(t, p, fc); len(got) != 4 {
		t.Fatalf("replaced file: %q", got)
	}
}

func TestCursorTimeFromAppliesWindowAndFloor(t *testing.T) {
	since := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	var c collect.Cursor
	if got := c.TimeFrom(since, 24*time.Hour); !got.Equal(since) {
		t.Fatalf("empty cursor: %v", got)
	}
	c.AdvanceTime(time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC))
	c.AdvanceTime(time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC)) // no retrocede
	if got := c.TimeFrom(since, 24*time.Hour); !got.Equal(time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)) {
		t.Fatalf("window: %v", got)
	}
	c.Time = time.Date(2026, 12, 1, 6, 0, 0, 0, time.UTC)
	if got := c.TimeFrom(since, 24*time.Hour); !got.Equal(since) {
		t.Fatalf("floor: %v", got)
	}
}

func TestVersionClassify(t *testing.T) {
	r := collect.VersionRange{Min: "2.1.300", Max: "2.1.340"}
	cases := map[string]collect.VersionStatus{
		"2.1.340":          collect.VersionTested,
		"v2.1.310":         collect.VersionTested,
		"2.1.341":          collect.VersionNewer,
		"2.2":              collect.VersionNewer,
		"2.1.299":          collect.VersionOlder,
		"2.1.340-beta.1":   collect.VersionTested,
		"":                 collect.VersionUnknown,
		"nightly-20261210": collect.VersionUnknown,
	}
	for v, want := range cases {
		if got := r.Classify(v); got != want {
			t.Errorf("Classify(%q) = %d, want %d", v, got, want)
		}
	}
}

func TestParseSince(t *testing.T) {
	got, err := collect.ParseSince("2026-12-01")
	must(t, err)
	if want := time.Date(2026, 11, 30, 23, 0, 0, 0, time.UTC); !got.Equal(want) {
		t.Fatalf("date = %v, want start of day in Madrid (%v)", got, want)
	}
	if _, err := collect.ParseSince("01/12/2026"); err == nil {
		t.Fatal("accepted a non ISO date")
	}
	if m := collect.MonthStart(time.Date(2026, 11, 30, 23, 30, 0, 0, time.UTC)); m.Month() != time.December {
		t.Fatalf("month start in Madrid: %v", m)
	}
}

// countParser cuenta líneas en su estado.
type countParser struct{ n int }

func (p *countParser) Begin(raw json.RawMessage) error {
	p.n = 0
	if len(raw) > 0 {
		return json.Unmarshal(raw, &p.n)
	}
	return nil
}
func (p *countParser) Line([]byte) error             { p.n++; return nil }
func (p *countParser) End() (json.RawMessage, error) { return json.Marshal(p.n) }

func TestReadLinesWithCarriesStateAndDropsItOnReread(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.jsonl")
	must(t, os.WriteFile(path, []byte("a\nb\n"), 0o644))
	p := &countParser{}
	fc, err := collect.ReadLinesWith(path, collect.FileCursor{}, p)
	must(t, err)
	f, _ := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	_, _ = f.WriteString("c\n")
	_ = f.Close()
	fc, err = collect.ReadLinesWith(path, fc, p)
	must(t, err)
	if string(fc.State) != "3" {
		t.Errorf("state %s, want 3", fc.State)
	}
	must(t, os.WriteFile(path, []byte("x\n"), 0o644)) // encoge: se relee desde 0
	fc, err = collect.ReadLinesWith(path, fc, p)
	must(t, err)
	if string(fc.State) != "1" {
		t.Errorf("state after reread %s, want 1", fc.State)
	}
}
