package collect_test

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/fake"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

const deviceID = "0193f2a1-7c4e-7b2a-9d3f-5e6a7b8c9d0e"

// harness es un harness inventado (fake.File) en una carpeta temporal, con
// un ejecutor y un sink que guarda lo encolado.
type harness struct {
	t      *testing.T
	dir    string
	db     *sql.DB
	runner *collect.Runner
	col    *fake.File
	now    time.Time
	queued []event.UsageEvent
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	dir := t.TempDir()
	h := &harness{t: t, dir: filepath.Join(dir, "harness"), now: time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)}
	must(t, os.MkdirAll(filepath.Join(h.dir, "usage"), 0o755))
	must(t, os.WriteFile(filepath.Join(h.dir, "version"), []byte("1.2.0\n"), 0o644))
	db, err := statedb.Open(context.Background(), filepath.Join(dir, "state.db"))
	must(t, err)
	t.Cleanup(func() { _ = db.Close() })
	h.db = db
	h.col = fake.NewFile(h.dir)
	h.restart()
	return h
}

// restart simula un daemon nuevo (p. ej. tras forge update).
func (h *harness) restart() {
	h.runner = collect.NewRunner(h.db, collect.Env{}, collect.DefaultPolicy(), slog.New(slog.NewTextHandler(io.Discard, nil)))
	h.runner.SetClock(func() time.Time { return h.now })
}

func (h *harness) sink(_ context.Context, _ *sql.Tx, events []event.UsageEvent) error {
	h.queued = append(h.queued, events...)
	return nil
}

func (h *harness) pass() collect.Outcome {
	h.t.Helper()
	out, err := h.runner.Run(context.Background(), h.col, deviceID, h.sink)
	must(h.t, err)
	return out
}

func (h *harness) state() collect.State {
	h.t.Helper()
	st, err := collect.LoadState(context.Background(), h.db, h.col.Kind(), h.now)
	must(h.t, err)
	return st
}

func (h *harness) cursor() collect.Cursor {
	h.t.Helper()
	cur, _, _, err := collect.LoadCursor(context.Background(), h.db, h.col.Kind())
	must(h.t, err)
	return cur
}

// usage1 es una línea de uso del formato 1; usage2, del 2.
func usage1(id string, at time.Time) string {
	return fmt.Sprintf(`{"type":"usage","id":%q,"session":"s1","at":%q,"provider":"anthropic","model":"m","in":10,"out":5,"prompt":"secreto"}`,
		id, at.Format(time.RFC3339))
}

func usage2(id string, at time.Time) string {
	return fmt.Sprintf(`{"type":"usage","id":%q,"session":"s1","at":%q,"provider":"anthropic","model":"m","tokens":{"input":10,"output":5}}`,
		id, at.Format(time.RFC3339))
}

// write añade líneas a un fichero de uso y le pone la fecha de modificación.
func (h *harness) write(name string, mtime time.Time, lines ...string) {
	h.t.Helper()
	p := filepath.Join(h.dir, "usage", name)
	f, err := os.OpenFile(p, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	must(h.t, err)
	for _, l := range lines {
		_, err = f.WriteString(l + "\n")
		must(h.t, err)
	}
	must(h.t, f.Close())
	must(h.t, os.Chtimes(p, mtime, mtime))
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func lines(n int, f func(i int) string) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = f(i)
	}
	return out
}

func TestMalformedRecordIsCountedAndCursorAdvances(t *testing.T) {
	h := newHarness(t)
	at := h.now.Add(-time.Hour)
	h.write("a.jsonl", at, usage1("m1", at), `{"type":"usage","session":"s1","at":"`+at.Format(time.RFC3339)+`","in":1,"out":1}`, usage1("m2", at))

	out := h.pass()
	if out.Status != collect.StatusOK || out.Events != 2 || out.Malformed != 1 {
		t.Fatalf("outcome = %+v", out)
	}
	if len(h.queued) != 2 {
		t.Fatalf("queued %d, want 2", len(h.queued))
	}
	if h.queued[0].DeviceID != deviceID {
		t.Fatalf("deviceId not stamped")
	}
	if got := h.state().Malformed["missing_id"]; got != 1 {
		t.Fatalf("malformed counter = %d", got)
	}
	// El cursor pasó la línea mala: la siguiente pasada no la vuelve a leer.
	out = h.pass()
	if out.Events != 0 || out.Malformed != 0 || len(h.queued) != 2 {
		t.Fatalf("second pass re-read: %+v", out)
	}
}

func TestMissingStructurePausesWithoutMovingCursorNorQueueing(t *testing.T) {
	h := newHarness(t)
	at := h.now.Add(-time.Hour)
	h.write("a.jsonl", at, usage1("m1", at))
	h.pass()
	before := h.cursor()

	// Como una tabla que desaparece.
	must(t, os.Rename(filepath.Join(h.dir, "usage"), filepath.Join(h.dir, "usage-v9")))
	out := h.pass()
	if out.Status != collect.StatusPaused || out.Reason != collect.ReasonFormat {
		t.Fatalf("outcome = %+v", out)
	}
	if st := h.state(); !st.Paused() || !strings.Contains(st.Detail, "missing usage directory") {
		t.Fatalf("state = %+v", st)
	}
	if fmt.Sprint(h.cursor()) != fmt.Sprint(before) || len(h.queued) != 1 {
		t.Fatalf("cursor moved or queued while paused")
	}
}

func TestQuarterMalformedPausesWithoutMovingCursorNorQueueing(t *testing.T) {
	h := newHarness(t)
	at := h.now.Add(-time.Hour)
	// 30 buenas y 10 sin tokens: 25 % de 40 ≥ 20 registros.
	good := lines(30, func(i int) string { return usage1(fmt.Sprintf("g%d", i), at) })
	bad := lines(10, func(i int) string { return usage2(fmt.Sprintf("b%d", i), at) })
	h.write("a.jsonl", at, append(good, bad...)...)

	out := h.pass()
	if out.Status != collect.StatusPaused || out.Reason != collect.ReasonMalformedRatio {
		t.Fatalf("outcome = %+v", out)
	}
	if len(h.queued) != 0 {
		t.Fatalf("queued %d events while paused", len(h.queued))
	}
	if len(h.cursor().Files) != 0 {
		t.Fatalf("cursor saved while paused: %+v", h.cursor())
	}
	if len(h.state().Malformed) != 0 {
		t.Fatalf("malformed counters of a paused pass were kept")
	}
}

func TestFewRecordsNeverPauseByRatio(t *testing.T) {
	h := newHarness(t)
	at := h.now.Add(-time.Hour)
	// 19 registros, todos malos: por debajo del mínimo de 20.
	h.write("a.jsonl", at, lines(19, func(i int) string { return usage2(fmt.Sprintf("b%d", i), at) })...)
	if out := h.pass(); out.Status != collect.StatusOK || out.Malformed != 19 {
		t.Fatalf("outcome = %+v", out)
	}
}

func TestActiveSourceWithoutDataPausesAfter24h(t *testing.T) {
	h := newHarness(t)
	at := h.now.Add(-time.Hour)
	h.write("a.jsonl", at, usage1("m1", at))
	h.pass()
	start := h.cursor()

	// El harness sigue escribiendo, pero con un tipo de línea que el parser
	// no conoce: 0 eventos y 0 errores.
	h.now = h.now.Add(time.Minute)
	h.write("a.jsonl", h.now, `{"type":"usage_v3","id":"x1","at":"`+h.now.Format(time.RFC3339)+`"}`)
	out := h.pass()
	if out.Status != collect.StatusOK || !out.Held {
		t.Fatalf("first quiet pass: %+v", out)
	}
	if fmt.Sprint(h.cursor()) != fmt.Sprint(start) {
		t.Fatalf("cursor moved over lines the parser ignored")
	}
	h.now = h.now.Add(23 * time.Hour)
	if out := h.pass(); out.Status != collect.StatusOK {
		t.Fatalf("paused before 24h: %+v", out)
	}
	h.now = h.now.Add(time.Hour)
	out = h.pass()
	if out.Status != collect.StatusPaused || out.Reason != collect.ReasonActiveWithoutData {
		t.Fatalf("after 24h: %+v", out)
	}
	if fmt.Sprint(h.cursor()) != fmt.Sprint(start) || len(h.queued) != 1 {
		t.Fatalf("cursor moved or queued")
	}
}

func TestQuietSourceWithoutActivityIsOK(t *testing.T) {
	h := newHarness(t)
	at := h.now.Add(-time.Hour)
	h.write("a.jsonl", at, usage1("m1", at))
	h.pass()
	h.now = h.now.Add(48 * time.Hour)
	if out := h.pass(); out.Status != collect.StatusOK || out.Held {
		t.Fatalf("idle source: %+v", out)
	}
}

func TestParserThatUnderstandsTheSourceResumesFromCursor(t *testing.T) {
	h := newHarness(t)
	at := h.now.Add(-2 * time.Hour)
	h.write("a.jsonl", at, usage1("old1", at), usage1("old2", at))
	h.pass()

	// El harness cambia a formato 2: el parser 1 no entiende 25 líneas nuevas.
	at2 := h.now.Add(-time.Hour)
	h.write("a.jsonl", at2, lines(25, func(i int) string { return usage2(fmt.Sprintf("n%d", i), at2) })...)
	if out := h.pass(); out.Status != collect.StatusPaused {
		t.Fatalf("format change did not pause: %+v", out)
	}
	// Mientras está en pausa llegan más registros.
	h.write("a.jsonl", h.now, usage2("n25", h.now))

	// En el mismo proceso no se reintenta antes de una hora.
	h.now = h.now.Add(10 * time.Minute)
	if out := h.pass(); out.Ran || out.Status != collect.StatusPaused {
		t.Fatalf("retried before an hour: %+v", out)
	}

	// Llega un CLI que entiende el formato 2: al arrancar se reintenta.
	h.col.Format = 2
	h.restart()
	out := h.pass()
	if out.Status != collect.StatusOK || out.Events != 26 {
		t.Fatalf("after update: %+v", out)
	}
	if len(h.queued) != 2+26 {
		t.Fatalf("queued %d, want 28 (nothing lost, nothing repeated)", len(h.queued))
	}
	if st := h.state(); st.Reason != "" || st.Detail != "" {
		t.Fatalf("pause reason kept: %+v", st)
	}
}

func TestPausedCollectorIsRetriedEveryHour(t *testing.T) {
	h := newHarness(t)
	must(t, os.Rename(filepath.Join(h.dir, "usage"), filepath.Join(h.dir, "gone")))
	if out := h.pass(); out.Status != collect.StatusPaused {
		t.Fatalf("not paused: %+v", out)
	}
	must(t, os.Rename(filepath.Join(h.dir, "gone"), filepath.Join(h.dir, "usage")))
	h.now = h.now.Add(59 * time.Minute)
	if out := h.pass(); out.Ran {
		t.Fatalf("retried before an hour")
	}
	h.now = h.now.Add(time.Minute)
	if out := h.pass(); !out.Ran || out.Status != collect.StatusOK {
		t.Fatalf("not retried after an hour: %+v", out)
	}
}

func TestNewerHarnessVersionIsUntestedButRead(t *testing.T) {
	h := newHarness(t)
	must(t, os.WriteFile(filepath.Join(h.dir, "version"), []byte("2.0.0"), 0o644))
	at := h.now.Add(-time.Hour)
	h.write("a.jsonl", at, usage1("m1", at))
	if out := h.pass(); out.Status != collect.StatusUntested || out.Events != 1 {
		t.Fatalf("outcome = %+v", out)
	}
	if v := h.queued[0].Tool.Version; v == nil || *v != "2.0.0" {
		t.Fatalf("tool.version = %v", v)
	}
}

func TestSanityChecksCountAsMalformed(t *testing.T) {
	h := newHarness(t)
	at := h.now.Add(-time.Hour)
	future := h.now.Add(2 * time.Hour)
	neg := `{"type":"usage","id":"neg","session":"s1","at":"` + at.Format(time.RFC3339) + `","provider":"p","model":"m","in":-1,"out":5}`
	h.write("a.jsonl", at, usage1("ok", at), usage1("future", future), neg)
	out := h.pass()
	st := h.state()
	if out.Events != 1 || st.Malformed[collect.MalformedFuture] != 1 || st.Malformed[collect.MalformedNegativeTokens] != 1 {
		t.Fatalf("outcome = %+v, malformed = %v", out, st.Malformed)
	}
}

func TestFirstRunReadsFromMonthStartAndResyncRereads(t *testing.T) {
	h := newHarness(t)
	lastMonth := time.Date(2026, 11, 20, 10, 0, 0, 0, time.UTC)
	thisMonth := time.Date(2026, 12, 2, 10, 0, 0, 0, time.UTC)
	h.write("a.jsonl", thisMonth, usage1("nov", lastMonth), usage1("dec", thisMonth))
	if out := h.pass(); out.Events != 1 {
		t.Fatalf("backfill read %d events, want only this month", out.Events)
	}

	ctx := context.Background()
	must(t, collect.RequestResync(ctx, h.db, collect.Resync{ID: "srv-1", Kind: h.col.Kind(), Since: lastMonth.Add(-24 * time.Hour)}, h.now))
	// La misma petición repetida no se duplica.
	must(t, collect.RequestResync(ctx, h.db, collect.Resync{ID: "srv-1", Kind: h.col.Kind(), Since: lastMonth}, h.now))
	if out := h.pass(); out.Events != 2 {
		t.Fatalf("resync read %d events, want 2", out.Events)
	}
	done, err := collect.ResyncDone(ctx, h.db)
	must(t, err)
	if len(done) != 1 || done[0] != "srv-1" {
		t.Fatalf("resync done = %v", done)
	}
	// Hecha: no se repite, y una vez confirmada no vuelve a entrar.
	if out := h.pass(); out.Events != 0 {
		t.Fatalf("resync repeated: %+v", out)
	}
	must(t, collect.ForgetResyncDone(ctx, h.db, done))
	must(t, collect.RequestResync(ctx, h.db, collect.Resync{Kind: h.col.Kind(), Since: lastMonth}, h.now))
	if out := h.pass(); out.Events != 2 {
		t.Fatalf("local resync: %+v", out)
	}
	if done, _ := collect.ResyncDone(ctx, h.db); len(done) != 0 {
		t.Fatalf("local resync reported to the server: %v", done)
	}
}

func TestNotInstalledIsNotRead(t *testing.T) {
	h := newHarness(t)
	must(t, os.RemoveAll(h.dir))
	out := h.pass()
	if out.Ran || h.state().Detected {
		t.Fatalf("read an absent harness: %+v", out)
	}
}

// cleaningFile es fake.File con limpieza de la fuente (como el truncado de
// VS Code): cuenta las llamadas y deja una marca en el cursor.
type cleaningFile struct {
	*fake.File
	calls int
}

func (c *cleaningFile) AfterCommit(_ context.Context, _ collect.Env, cur collect.Cursor) (collect.Cursor, bool, error) {
	c.calls++
	cur.SetFile("cleaned", collect.FileCursor{})
	return cur, true, nil
}

func TestSourceIsCleanedOnlyAfterACleanAcceptedPass(t *testing.T) {
	h := newHarness(t)
	col := &cleaningFile{File: h.col}
	run := func() collect.Outcome {
		out, err := h.runner.Run(context.Background(), col, deviceID, h.sink)
		must(t, err)
		return out
	}
	at := h.now.Add(-time.Hour)

	// Pasada con un malformado: se acepta, pero no se limpia.
	h.write("a.jsonl", at, usage1("m1", at), `{"type":"usage","session":"s1","at":"`+at.Format(time.RFC3339)+`","in":1,"out":1}`)
	if out := run(); out.Malformed != 1 || col.calls != 0 {
		t.Fatalf("cleaned after a pass with malformed records: %+v, calls=%d", out, col.calls)
	}

	// Pasada limpia: se limpia y se guarda el cursor que devuelve.
	h.write("a.jsonl", at, usage1("m2", at))
	if out := run(); out.Events != 1 || col.calls != 1 {
		t.Fatalf("not cleaned after a clean pass: %+v, calls=%d", out, col.calls)
	}
	if _, ok := h.cursor().Files["cleaned"]; !ok {
		t.Fatalf("cursor returned by the cleanup not saved: %+v", h.cursor())
	}

	// En pausa (25 % malformados), no se limpia.
	good := lines(30, func(i int) string { return usage1(fmt.Sprintf("g%d", i), at) })
	bad := lines(10, func(i int) string { return usage2(fmt.Sprintf("b%d", i), at) })
	h.write("a.jsonl", at, append(good, bad...)...)
	if out := run(); out.Status != collect.StatusPaused || col.calls != 1 {
		t.Fatalf("cleaned while paused: %+v, calls=%d", out, col.calls)
	}
}
