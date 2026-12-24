package translate

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/channels"
	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
	"github.com/hiberus-industria/forge/cli/internal/journal"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

func must(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// harness es un ejecutor sobre un diario y un state.db temporales.
type harness struct {
	t      testing.TB
	dir    string
	db     *sql.DB
	runner *Runner
	filter channels.Filter
	now    time.Time
}

// everything deja pasar todo lo de las herramientas de los tests.
var everything = channels.NewFilter([]api.Channel{{ToolKind: "claude_code", Provider: "*"}, {ToolKind: "codex", Provider: "*"}, {ToolKind: "copilot_cli", Provider: "*"}, {ToolKind: "copilot_vscode", Provider: "*"}, {ToolKind: "fake", Provider: "paid"}})

var noon = time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)

func newHarness(t testing.TB) *harness {
	t.Helper()
	root := t.TempDir()
	db, err := statedb.Open(context.Background(), filepath.Join(root, "state.db"))
	must(t, err)
	t.Cleanup(func() { _ = db.Close() })
	h := &harness{t: t, dir: filepath.Join(root, "telemetry"), db: db, filter: everything, now: noon}
	h.restart()
	return h
}

// restart es otro daemon sobre el mismo diario.
func (h *harness) restart() {
	h.runner = NewRunner(Config{
		DB: h.db, Dir: h.dir, Tools: Tools(), Log: slog.New(slog.DiscardHandler),
		Env: collect.Env{UserHome: "/home/ana", Git: gitctx.NewResolver("/home/ana", nil)},
		Hosts: func(_ context.Context, alias string) string {
			return strings.Replace(alias, "github-trabajo", "github.com", 1)
		},
	})
	h.runner.SetClock(func() time.Time { return h.now })
}

// receive escribe registros en el diario, como haría el receptor.
func (h *harness) receive(lines ...journal.Line) {
	h.t.Helper()
	must(h.t, journal.NewWriter(h.dir, "receiver").Append(lines))
}

func (h *harness) pass(t Tool) []Report {
	h.t.Helper()
	start := time.Now()
	r, err := h.runner.Pass(context.Background(), t, h.filter, true)
	must(h.t, err)
	if _, bench := h.t.(*testing.B); !bench && h.runner.budget > 0 && time.Since(start) > passBudget/2 {
		h.t.Fatal("the pass goes round in circles")
	}
	return r
}

// send vacía la cola, como al enviar, y la devuelve en orden.
func (h *harness) send() []event.UsageEvent {
	h.t.Helper()
	rows, err := h.db.Query("SELECT payload FROM outbox ORDER BY seq")
	must(h.t, err)
	defer func() { _ = rows.Close() }()
	var out []event.UsageEvent
	for rows.Next() {
		var raw []byte
		must(h.t, rows.Scan(&raw))
		must(h.t, event.ValidateJSON(raw))
		var e event.UsageEvent
		must(h.t, json.Unmarshal(raw, &e))
		out = append(out, e)
	}
	must(h.t, rows.Err())
	h.exec("DELETE FROM outbox")
	return out
}

func (h *harness) exec(q string, args ...any) {
	h.t.Helper()
	_, err := h.db.Exec(q, args...)
	must(h.t, err)
}

// one lee un valor de state.db.
func one[T any](h *harness, q string, args ...any) T {
	h.t.Helper()
	var v T
	must(h.t, h.db.QueryRow(q, args...).Scan(&v))
	return v
}

func (h *harness) notes() []journal.Use {
	h.t.Helper()
	r := journal.NewReader(h.dir, nil, time.Time{}).Only(daemonProcess)
	defer r.Close()
	var out []journal.Use
	for r.Next() {
		if u := r.Line().Use; u != nil {
			out = append(out, *u)
		}
	}
	must(h.t, r.Err())
	return out
}

// resync pide una relectura.
func (h *harness) resync(kind string, since time.Time) {
	h.t.Helper()
	must(h.t, collect.RequestResync(context.Background(), h.db, collect.Resync{Kind: kind, Since: since}, h.now))
}

func value(s *string) string {
	if s == nil {
		return "<null>"
	}
	return *s
}

func number(s string) json.Number { return json.Number(s) }

// fixtureDir son las señales de las herramientas reales contra el modelo simulado, tal
// como quedan en el diario (tools/otlp-viability/fixtures.py). FORGE_FIXTURES las cambia
// por las de otra versión.
func fixtureDir() string {
	if d := os.Getenv("FORGE_FIXTURES"); d != "" {
		return d
	}
	return "testdata"
}

// Los fixtures salen de este equipo: nada suyo ni de lo que se habló puede quedar en ellos.
func TestFixturesArePublic(t *testing.T) {
	foreign := regexp.MustCompile(`@|/tmp/|/Users/|CENTINELA|/home/([^a]|a[^n]|an[^a]|ana[^/"])`)
	files := 0
	must(t, filepath.WalkDir(fixtureDir(), func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		files++
		b, err := os.ReadFile(path)
		if m := foreign.Find(b); m != nil {
			t.Errorf("%s: %q", path, m)
		}
		return err
	}))
	if files < 40 {
		t.Errorf("only %d files", files)
	}
}

func jsonLines[T any](t testing.TB, path string, decode func([]byte) (T, error)) []T {
	t.Helper()
	f, err := os.Open(path)
	must(t, err)
	defer func() { _ = f.Close() }()
	var out []T
	sc := bufio.NewScanner(f)
	sc.Buffer(nil, 1<<20)
	for sc.Scan() {
		v, err := decode(sc.Bytes())
		must(t, err)
		out = append(out, v)
	}
	must(t, sc.Err())
	return out
}

// fixture lee el diario de un caso.
func fixture(t testing.TB, source, name string) []journal.Line {
	t.Helper()
	return jsonLines(t, filepath.Join(fixtureDir(), source, name, "journal.jsonl"), journal.Decode)
}

// replay pone un caso en el diario con sus horas, y el reloj justo después.
func (h *harness) replay(lines []journal.Line) {
	h.t.Helper()
	last := lines[len(lines)-1].At
	must(h.t, os.MkdirAll(h.dir, 0o755))
	f, err := os.OpenFile(filepath.Join(h.dir, last.Format(time.DateOnly)+".receiver.jsonl"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	must(h.t, err)
	for _, l := range lines {
		must(h.t, json.NewEncoder(f).Encode(l))
	}
	must(h.t, f.Close())
	h.now = last.Add(time.Second)
}

// served es una llamada tal como la contestó el modelo.
type served struct {
	ID    string `json:"id"`
	What  string `json:"what"`
	Total int    `json:"total"`
	Read  int    `json:"read"`
	Write int    `json:"write"`
	Out   int    `json:"out"`
	Model string `json:"model"`
}

func servedCalls(t testing.TB, source, name string) []served {
	t.Helper()
	all := jsonLines(t, filepath.Join(fixtureDir(), source, name, "served.jsonl"), func(b []byte) (s served, err error) {
		return s, json.Unmarshal(b, &s)
	})
	var out []served
	for _, s := range all {
		if s.Total > 0 { // las demás fallaron
			out = append(out, s)
		}
	}
	return out
}

// spent es lo que gastó un uso, en la forma de served.
func spent(e event.UsageEvent) served {
	write := e.Tokens.CacheWrite5M + e.Tokens.CacheWrite1H
	return served{Total: e.Tokens.Input + e.Tokens.CacheRead + write, Read: e.Tokens.CacheRead, Write: write, Out: e.Tokens.Output, Model: e.Model.Raw}
}
