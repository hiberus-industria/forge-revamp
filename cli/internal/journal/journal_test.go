package journal

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func at(s string) time.Time {
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		panic(err)
	}
	return t
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func files(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	must(t, err)
	var out []string
	for _, e := range entries {
		out = append(out, e.Name())
	}
	return out
}

// names lee desde pos y devuelve los nombres de los registros y la posición final.
func names(t *testing.T, dir string, pos Position, since time.Time) ([]string, Position, int) {
	t.Helper()
	r := NewReader(dir, pos, since)
	defer r.Close()
	var out []string
	for r.Next() {
		out = append(out, r.Line().Name)
	}
	must(t, r.Err())
	return out, r.Position(), r.Broken()
}

func TestLineRoundTrip(t *testing.T) {
	dir := t.TempDir()
	w := NewWriter(dir, "receiver")
	now := at("2026-12-24T09:12:03Z")
	w.now = func() time.Time { return now }
	n, path := json.Number("37"), "~/a"
	l := Line{
		Kind: Call, Source: "tool", Origin: Port, Name: "chat", Start: at("2026-12-24T09:12:01Z"), End: at("2026-12-24T09:12:02Z"),
		Trace: "aa", Span: "bb", Parent: "cc",
		Res:     map[string]any{"service.name": "x"},
		Attrs:   map[string]any{"as_text": "1040", "as_number": json.Number("8.128499999999999e-05"), "flag": true},
		Unknown: map[string]*json.Number{"new_tokens": &n, "note": nil},
		Use:     &Use{Event: "sha256:x", Rev: 2, Path: &path, Measures: json.RawMessage(`{"a":1}`)},
	}
	must(t, w.Append([]Line{l}))
	l.At = now
	r := NewReader(dir, nil, time.Time{})
	defer r.Close()
	if !r.Next() || !reflect.DeepEqual(r.Line(), l) {
		t.Fatalf("got %+v, %v\nwant %+v", r.Line(), r.Err(), l)
	}
	file := filepath.Join(dir, "2026-12-24.receiver.jsonl")
	raw, err := os.ReadFile(file)
	must(t, err)
	// Solo lo lee su dueño. En Windows, lo que manda es la carpeta de la persona.
	if st, err := os.Stat(file); err != nil || (runtime.GOOS != "windows" && st.Mode().Perm() != 0o600) {
		t.Fatalf("permissions: %v, %v", st.Mode(), err)
	}
	if !strings.Contains(string(raw), `"unknown":{"new_tokens":37,"note":null}`) {
		t.Fatalf("unknown attributes must be a number or null: %s", raw)
	}
}

func TestRotatesByUTCDayAndPrunesOnlyItsOwn(t *testing.T) {
	dir := t.TempDir()
	for _, n := range []string{
		"2026-11-22.receiver.jsonl",                               // 32 días: fuera
		"2026-11-23.receiver.jsonl",                               // 31 días: lleva las primeras horas en Madrid de hace 30
		"2026-11-01.daemon.jsonl",                                 // de otro proceso
		"copilot-cli.jsonl", "2026-11-01.receiver.jsonl.bak", "x", // no son del diario
	} {
		must(t, os.WriteFile(filepath.Join(dir, n), []byte("{}\n"), 0o600))
	}
	w := NewWriter(dir, "receiver")
	write := func(now, name string) {
		w.now = func() time.Time { return at(now) }
		must(t, w.Append([]Line{{Kind: Call, Name: name}}))
	}
	write("2026-12-25T00:30:00+01:00", "a") // aún 24 en UTC
	if want := []string{"2026-11-01.daemon.jsonl", "2026-11-01.receiver.jsonl.bak", "2026-11-23.receiver.jsonl", "2026-12-24.receiver.jsonl", "copilot-cli.jsonl", "x"}; !slices.Equal(files(t, dir), want) {
		t.Fatalf("files = %v", files(t, dir))
	}
	write("2026-12-25T00:00:00Z", "b")
	write("2026-12-24T23:59:00Z", "c") // el reloj se atrasa: sigue en el fichero nuevo
	got := files(t, dir)
	if slices.Contains(got, "2026-11-23.receiver.jsonl") || !slices.Contains(got, "2026-12-25.receiver.jsonl") {
		t.Fatalf("files = %v", got)
	}
	b, err := os.ReadFile(filepath.Join(dir, "2026-12-25.receiver.jsonl"))
	must(t, err)
	if strings.Count(string(b), "\n") != 2 {
		t.Fatalf("the clock going back must not reopen the previous day:\n%s", b)
	}
}

// Un corte de luz deja una línea a medias: se pierde ella, no la siguiente.
func TestAppendsAfterATornLine(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "2026-12-24.receiver.jsonl")
	must(t, os.WriteFile(p, []byte("{\"kind\":\"call\",\"name\":\"a\"}\n{\"kind\":\"ca"), 0o600))
	w := NewWriter(dir, "receiver")
	w.now = func() time.Time { return at("2026-12-24T10:00:00Z") }
	got, pos, _ := names(t, dir, nil, time.Time{})
	if !slices.Equal(got, []string{"a"}) {
		t.Fatalf("an unfinished line must wait: %v", got)
	}
	must(t, w.Append([]Line{{Kind: Call, Name: "b"}}))
	got, _, broken := names(t, dir, pos, time.Time{})
	if !slices.Equal(got, []string{"b"}) || broken != 1 {
		t.Fatalf("got %v, %d broken", got, broken)
	}
}

// flaky es un fichero real cuyo Write o Sync falla, como con el disco lleno.
type flaky struct {
	*os.File
	partial int // bytes que llega a escribir; -1 = todos
	sync    error
}

func (f flaky) WriteAt(b []byte, off int64) (int, error) {
	if f.partial < 0 {
		return f.File.WriteAt(b, off)
	}
	n, err := f.File.WriteAt(b[:f.partial], off)
	return n, errors.Join(err, syscall.ENOSPC)
}

func (f flaky) Sync() error { return f.sync }

func TestFailedWriteLeavesNothingBehind(t *testing.T) {
	for name, broken := range map[string]flaky{
		"partial write": {partial: 5},
		"failed sync":   {partial: -1, sync: syscall.EIO},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			w := NewWriter(dir, "receiver")
			must(t, w.Append([]Line{{Kind: Call, Name: "a"}}))
			w.open = func(p string) (file, error) {
				f, err := os.OpenFile(p, os.O_RDWR|os.O_CREATE, 0o600)
				return flaky{File: f, partial: broken.partial, sync: broken.sync}, err
			}
			if err := w.Append([]Line{{Kind: Call, Name: "lost"}, {Kind: Call, Name: "lost"}}); err == nil {
				t.Fatal("append must fail")
			}
			if err := w.Writable(); err == nil {
				t.Fatal("the journal must not look writable")
			}
			w.open = openFile
			must(t, w.Writable())
			must(t, w.Append([]Line{{Kind: Call, Name: "b"}}))
			got, _, bad := names(t, dir, nil, time.Time{})
			if !slices.Equal(got, []string{"a", "b"}) || bad != 0 {
				t.Fatalf("got %v, %d broken", got, bad)
			}
			if fs := files(t, dir); len(fs) != 1 {
				t.Fatalf("the probe must leave nothing: %v", fs)
			}
		})
	}
}

func TestDeletedFolderComesBack(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "telemetry")
	w := NewWriter(dir, "receiver")
	must(t, w.Append([]Line{{Kind: Call, Name: "a"}}))
	must(t, os.RemoveAll(dir))
	must(t, w.Append([]Line{{Kind: Call, Name: "b"}}))
	if got, _, _ := names(t, dir, nil, time.Time{}); !slices.Equal(got, []string{"b"}) {
		t.Fatalf("got %v", got)
	}
}

// Dos procesos escriben a la vez, y el lector sigue a los dos por su posición.
func TestReaderFollowsConcurrentWriters(t *testing.T) {
	dir := t.TempDir()
	const each = 40
	var wg sync.WaitGroup
	for _, p := range []string{"receiver", "daemon"} {
		w := NewWriter(dir, p)
		for g := range 2 { // y cada uno, desde varias peticiones
			wg.Go(func() {
				for i := range each / 2 {
					if err := w.Append([]Line{{Kind: Call, Name: fmt.Sprintf("%s-%d-%d", p, g, i)}}); err != nil {
						t.Error(err)
					}
				}
			})
		}
	}
	done := make(chan struct{})
	go func() { wg.Wait(); close(done) }()
	seen := map[string]int{}
	var pos Position
	for finished := false; !finished; {
		select {
		case <-done:
			finished = true // una lectura más, ya con todo escrito
		default:
		}
		var got []string
		got, pos, _ = names(t, dir, pos, time.Time{})
		for _, n := range got {
			seen[n]++
		}
	}
	if len(seen) != 2*each {
		t.Fatalf("read %d lines, want %d", len(seen), 2*each)
	}
	for n, c := range seen {
		if c != 1 {
			t.Errorf("%s read %d times", n, c)
		}
	}
}

func TestReaderSinceAndStalePositions(t *testing.T) {
	dir := t.TempDir()
	put := func(name, body string) { must(t, os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600)) }
	line := func(n string) string { return `{"kind":"call","name":"` + n + `"}` + "\n" }
	put("2026-12-21.receiver.jsonl", line("21"))
	put("2026-12-22.receiver.jsonl", line("22"))
	put("2026-12-23.receiver.jsonl", line("23")+"\nroto\n"+line("23b"))
	put("copilot-cli.jsonl", line("otro"))
	got, _, broken := names(t, dir, nil, at("2026-12-23T12:00:00Z"))
	if !slices.Equal(got, []string{"22", "23", "23b"}) || broken != 1 {
		t.Fatalf("since: %v, %d broken", got, broken)
	}

	// Un fichero que ya no es el que se leyó se lee de nuevo; uno podado se olvida.
	_, pos, _ := names(t, dir, nil, time.Time{})
	pos["2026-11-01.receiver.jsonl"] = 10
	put("2026-12-21.receiver.jsonl", line("uno nuevo y más largo"))
	put("2026-12-22.receiver.jsonl", "")
	got, pos, _ = names(t, dir, pos, time.Time{})
	if !slices.Equal(got, []string{"uno nuevo y más largo"}) {
		t.Fatalf("stale positions: %v", got)
	}
	if _, ok := pos["2026-11-01.receiver.jsonl"]; ok {
		t.Fatalf("position = %v", pos)
	}
	if got, _, _ := names(t, filepath.Join(dir, "nada"), nil, time.Time{}); got != nil {
		t.Fatalf("missing folder: %v", got)
	}
}

// Lo que cuesta sincronizar en cada petición, con el tamaño de una petición normal
// (unas líneas) y con varias a la vez.
func BenchmarkAppend(b *testing.B) {
	lines := make([]Line, 5)
	for i := range lines {
		lines[i] = Line{Kind: Call, Source: "tool", Origin: Port, Name: "chat", Attrs: map[string]any{
			"session": "a4b10bb9-e662-4dc4-ba6b-432d7f786595", "model": "m", "input": json.Number("1040"), "output": json.Number("50"),
		}}
	}
	b.Run("one request", func(b *testing.B) {
		w := NewWriter(b.TempDir(), "receiver")
		for b.Loop() {
			if err := w.Append(lines); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("20 at once", func(b *testing.B) {
		w := NewWriter(b.TempDir(), "receiver")
		for b.Loop() {
			var wg sync.WaitGroup
			for range 20 {
				wg.Go(func() {
					if err := w.Append(lines); err != nil {
						b.Error(err)
					}
				})
			}
			wg.Wait()
		}
	})
}

// Los apuntes de los usos se buscan en los ficheros del daemon, sin leer los demás.
func TestOnlyOneProcess(t *testing.T) {
	dir := t.TempDir()
	for _, p := range []string{"daemon", "receiver"} {
		must(t, NewWriter(dir, p).Append([]Line{{Kind: Event, Name: p}}))
	}
	r := NewReader(dir, nil, time.Time{}).Only("daemon")
	defer r.Close()
	if !r.Next() || r.Line().Name != "daemon" || r.Next() || len(r.Position()) != 1 {
		t.Fatalf("last = %+v, position = %v", r.Line(), r.Position())
	}
}
