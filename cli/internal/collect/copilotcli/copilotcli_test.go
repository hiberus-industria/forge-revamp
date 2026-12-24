package copilotcli

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/schema"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// t0 es el inicio de la sesión escrita a mano.
var t0 = time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)

const device = "0193f2a1-7c4e-7b2a-9d3f-5e6a7b8c9d0e"

// fakeGit resuelve cualquier ruta al repo de Ana, sin reflog.
type fakeGit struct{}

func (fakeGit) Resolve(_ context.Context, path string) (gitctx.Context, error) {
	p, kind := gitctx.NormalizePath(path, "/home/ana")
	return gitctx.Context{Repo: "github.com/hiberus-i50/vw-picking", Path: p, PathKind: kind}, nil
}

// source es una carpeta de Copilot CLI ($COPILOT_HOME) con una BD creada
// desde fixtures SQL.
type source struct {
	t    *testing.T
	dir  string
	path string
	db   *sql.DB
	vars map[string]string
}

func newSource(t *testing.T, fixtures ...string) *source {
	t.Helper()
	dir := t.TempDir()
	s := &source{t: t, dir: dir, path: filepath.Join(dir, dbName), vars: map[string]string{HomeEnv: dir}}
	s.db = openRW(t, s.path)
	for _, f := range fixtures {
		raw, err := os.ReadFile(filepath.Join("testdata", f))
		must(t, err)
		s.exec(string(raw))
	}
	return s
}

func openRW(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=journal_mode(wal)")
	must(t, err)
	db.SetMaxOpenConns(1)
	must(t, db.Ping())
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func (s *source) exec(q string, args ...any) {
	s.t.Helper()
	if _, err := s.db.Exec(q, args...); err != nil {
		s.t.Fatalf("exec: %v", err)
	}
}

func (s *source) env() collect.Env {
	return collect.Env{UserHome: "/home/ana", Getenv: func(k string) string { return s.vars[k] }, Git: fakeGit{}}
}

func newCollector() *Collector {
	c := New()
	c.Version = func(context.Context, collect.Env) string { return "1.0.124" }
	return c
}

func (s *source) collect(cur collect.Cursor, since time.Time) (collect.Batch, collect.Cursor) {
	s.t.Helper()
	b, next, err := newCollector().Collect(context.Background(), s.env(), cur, since)
	if err != nil {
		s.t.Fatal(err)
	}
	return b, next
}

// insert añade una llamada con tokens simples.
func (s *source) insert(id int, session string, at time.Time, nano int64) {
	s.t.Helper()
	s.exec(`INSERT INTO assistant_usage_events (id, session_id, model, input_tokens, output_tokens, cache_read_tokens,
		cache_write_tokens, reasoning_tokens, total_nano_aiu, duration_ms, initiator, created_at)
		VALUES (?, ?, 'claude-sonnet-4.5', 10, 5, 0, 0, 0, ?, 100, 'agent', ?)`, id, session, nano, at.Format(time.RFC3339Nano))
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func byID(evs []event.UsageEvent) map[string]event.UsageEvent {
	out := map[string]event.UsageEvent{}
	for _, e := range evs {
		out[e.EventID] = e
	}
	return out
}

func id(t *testing.T, session string, row int) string {
	t.Helper()
	v, err := event.ID(Kind, session, strconv.Itoa(row))
	must(t, err)
	return v
}

func str(p *string) string {
	if p == nil {
		return "<nil>"
	}
	return *p
}

func TestHandwrittenSession(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	b, _ := s.collect(collect.Cursor{}, t0)
	want := map[string]int{malformedCache: 1, malformedReasoning: 1}
	if !reflect.DeepEqual(b.Malformed, want) {
		t.Fatalf("malformed = %v, want %v", b.Malformed, want)
	}
	got := byID(b.Events)
	if len(got) != 4 || b.Read != 6 {
		t.Fatalf("events = %d, read = %d; want 4 events of 6 read (coste 0 descartada sin contar)", len(got), b.Read)
	}
	for i := range b.Events {
		e := &b.Events[i]
		e.DeviceID = device
		if reason := translate.Check(e, t0.Add(time.Hour), time.Hour); reason != "" {
			t.Errorf("%s fails %s", e.EventID, reason)
		}
	}

	e := got[id(t, "ses_ana_0001", 1)]
	wantTok := event.Tokens{Input: 1100, Output: 300, Reasoning: 80, CacheRead: 5000, CacheWrite5M: 400}
	if e.Tokens != wantTok {
		t.Errorf("tokens = %+v, want %+v (input sin caché, output sin reasoning, D111)", e.Tokens, wantTok)
	}
	if e.Reported.Credits == nil || *e.Reported.Credits != 0.0546147 || e.Reported.CostUSD != nil {
		t.Errorf("reported = %v/%v, want 0.0546147 credits and no cost", e.Reported.Credits, e.Reported.CostUSD)
	}
	if !e.OccurredAt.Equal(t0.Add(4*time.Second)) || e.DurationMs == nil || *e.DurationMs != 3000 {
		t.Errorf("occurredAt = %v, duration = %v", e.OccurredAt, e.DurationMs)
	}
	if e.Provider.Raw != "github-copilot" || e.Model.Raw != "claude-sonnet-4.5" || e.Tool.Kind != "copilot_cli" ||
		str(e.Tool.Version) != "1.0.124" || e.Session.ExternalID != "ses_ana_0001" || e.Session.ParentExternalID != nil {
		t.Errorf("provider/model/tool/session = %s %s %s %s %+v", e.Provider.Raw, e.Model.Raw, e.Tool.Kind, str(e.Tool.Version), e.Session)
	}
	if e.Initiator == nil || e.Initiator.Value != "user" || e.Effort == nil || e.Effort.Value != "high" {
		t.Errorf("initiator/effort = %v/%v", e.Initiator, e.Effort)
	}
	// Sin reflog, la rama es la de la sesión (al empezar).
	if str(e.Context.Path) != "~/dev/vw-picking" || str(e.Context.Repo) != "github.com/hiberus-i50/vw-picking" ||
		str(e.Context.Branch) != "main" || e.ContextLimit != nil {
		t.Errorf("context = %s %s %s, limit %v", str(e.Context.Path), str(e.Context.Repo), str(e.Context.Branch), e.ContextLimit)
	}
	if e := got[id(t, "ses_ana_0001", 3)]; e.Initiator.Value != "subagent" || e.Effort.Value != "medium" {
		t.Errorf("sub-agent: %v %v", e.Initiator, e.Effort)
	}
	if e := got[id(t, "ses_ana_0001", 4)]; e.Initiator.Value != "compaction" || *e.Reported.Credits != 0.12 || e.Effort != nil {
		t.Errorf("compaction: %v %v %v", e.Initiator, *e.Reported.Credits, e.Effort)
	}
	// Fila antigua: initiator nulo, fecha de datetime('now'), esfuerzo
	// desconocido nulo, sin duración, sesión sin rama.
	e = got[id(t, "ses_ana_0002", 5)]
	if e.Initiator != nil || e.Effort != nil || e.DurationMs != nil || e.Context.Branch != nil ||
		!e.OccurredAt.Equal(t0.Add(time.Minute)) || *e.Reported.Credits != 1 {
		t.Errorf("old row: %v %v %v %s %v %v", e.Initiator, e.Effort, e.DurationMs, str(e.Context.Branch), e.OccurredAt, *e.Reported.Credits)
	}
}

func TestRealFixture(t *testing.T) {
	s := newSource(t, "session-store.sql")
	b, cur := s.collect(collect.Cursor{}, time.Time{})
	var rows, users, compactions int
	must(t, s.db.QueryRow(`SELECT count(*), sum(initiator = 'user'), sum(initiator = 'compaction')
		FROM assistant_usage_events WHERE total_nano_aiu > 0`).Scan(&rows, &users, &compactions))
	if len(b.Malformed) != 0 || len(b.Events) != rows || b.Read != rows {
		t.Fatalf("events = %d, read = %d, malformed = %v; want %d", len(b.Events), b.Read, b.Malformed, rows)
	}
	count := map[string]int{}
	for i := range b.Events {
		e := &b.Events[i]
		e.DeviceID = device
		if reason := translate.Check(e, time.Date(2026, 12, 11, 0, 0, 0, 0, time.UTC), time.Hour); reason != "" {
			t.Fatalf("%s fails %s", e.EventID, reason)
		}
		count[fmt.Sprint(e.Initiator.Value)]++
	}
	if count["user"] != users || count["compaction"] != compactions {
		t.Errorf("initiators = %v; want %d user, %d compaction", count, users, compactions)
	}
	if b, _ := s.collect(cur, time.Time{}); len(b.Events) != 0 || b.Read != 0 {
		t.Fatalf("second pass re-read %d events", len(b.Events))
	}
}

func TestEventIDStable(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	a, _ := s.collect(collect.Cursor{}, time.Time{})
	b, _ := s.collect(collect.Cursor{}, time.Time{})
	if len(a.Events) == 0 || len(a.Events) != len(b.Events) {
		t.Fatalf("passes differ: %d vs %d", len(a.Events), len(b.Events))
	}
	for i := range a.Events {
		if a.Events[i].EventID != b.Events[i].EventID {
			t.Fatal("eventId changed between passes")
		}
	}
	if _, ok := byID(a.Events)[id(t, "ses_ana_0001", 1)]; !ok {
		t.Error(`eventId is not hash("copilot_cli", session_id, id)`)
	}
}

func TestCursorReadsEachRowOnce(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	_, cur := s.collect(collect.Cursor{}, time.Time{})
	if b, _ := s.collect(cur, time.Time{}); len(b.Events) != 0 || b.Read != 0 || len(b.Malformed) != 0 {
		t.Fatalf("second pass re-read %d events, %v", len(b.Events), b.Malformed)
	}
	s.insert(8, "ses_ana_0001", t0.Add(time.Hour), 1000)
	b, cur := s.collect(cur, time.Time{})
	if len(b.Events) != 1 || b.Events[0].EventID != id(t, "ses_ana_0001", 8) {
		t.Fatalf("new row: %d events", len(b.Events))
	}
	if b, _ := s.collect(cur, time.Time{}); len(b.Events) != 0 {
		t.Fatalf("re-read %d events", len(b.Events))
	}
}

func TestSinceIsTheFloor(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	b, cur := s.collect(collect.Cursor{}, t0.Add(25*time.Second))
	if len(b.Events) != 2 { // compactación y la fila antigua
		t.Fatalf("events since floor = %d", len(b.Events))
	}
	if b, _ := s.collect(cur, t0.Add(25*time.Second)); b.Read != 0 {
		t.Fatalf("rows before since re-read: %d", b.Read)
	}
}

func TestRecreatedDatabaseIsReadFromScratch(t *testing.T) {
	t.Run("fewer rows than the cursor", func(t *testing.T) {
		s := newSource(t, "handwritten.sql")
		_, cur := s.collect(collect.Cursor{}, time.Time{})
		s.exec("DELETE FROM assistant_usage_events WHERE id > 3")
		b, _ := s.collect(cur, time.Time{})
		if len(b.Events) != 2 {
			t.Fatalf("max(id) below the cursor: %d events, want 2 re-read", len(b.Events))
		}
	})
	t.Run("new file with the same name", func(t *testing.T) {
		s := newSource(t, "handwritten.sql")
		_, cur := s.collect(collect.Cursor{}, time.Time{})
		must(t, s.db.Close())
		for _, suffix := range []string{"-wal", "-shm"} {
			_ = os.Remove(s.path + suffix)
		}
		// La nueva se crea con la vieja aún en su sitio: son dos ficheros
		// distintos seguro. El inodo reutilizado lo prueba collect.FileIdentity.
		fresh := newSource(t, "handwritten.sql")
		must(t, fresh.db.Close())
		must(t, os.Rename(fresh.path, s.path))
		if b, _ := s.collect(cur, time.Time{}); len(b.Events) != 4 {
			t.Fatalf("recreated database: %d events", len(b.Events))
		}
	})
}

func TestStructure(t *testing.T) {
	collectErr := func(s *source) error {
		_, _, err := newCollector().Collect(context.Background(), s.env(), collect.Cursor{}, time.Time{})
		return err
	}
	t.Run("no database is a format error", func(t *testing.T) {
		env := collect.Env{UserHome: t.TempDir()}
		_, _, err := newCollector().Collect(context.Background(), env, collect.Cursor{}, time.Time{})
		if !errors.Is(err, collect.ErrFormat) {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("missing total_nano_aiu pauses", func(t *testing.T) {
		s := newSource(t, "handwritten.sql")
		s.exec("ALTER TABLE assistant_usage_events DROP COLUMN total_nano_aiu")
		if err := collectErr(s); !errors.Is(err, collect.ErrFormat) || !strings.Contains(err.Error(), "assistant_usage_events.total_nano_aiu") {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("missing sessions.cwd pauses", func(t *testing.T) {
		s := newSource(t, "handwritten.sql")
		s.exec("ALTER TABLE sessions DROP COLUMN cwd")
		if err := collectErr(s); !errors.Is(err, collect.ErrFormat) {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("missing usage table in a recent schema pauses", func(t *testing.T) {
		s := newSource(t, "handwritten.sql")
		s.exec("DROP TABLE assistant_usage_events")
		if err := collectErr(s); !errors.Is(err, collect.ErrFormat) {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("old schema without the usage table has nothing to read", func(t *testing.T) {
		s := newSource(t)
		s.exec("CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (4)")
		s.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, summary TEXT)")
		b, _, err := newCollector().Collect(context.Background(), s.env(), collect.Cursor{}, time.Time{})
		if err != nil || len(b.Events) != 0 || b.Read != 0 {
			t.Fatalf("events %d read %d err %v", len(b.Events), b.Read, err)
		}
	})
	t.Run("optional columns may be missing", func(t *testing.T) {
		s := newSource(t, "handwritten.sql")
		for _, c := range []string{"initiator", "reasoning_effort", "reasoning_tokens", "duration_ms"} {
			s.exec("ALTER TABLE assistant_usage_events DROP COLUMN " + c)
		}
		s.exec("ALTER TABLE sessions DROP COLUMN branch")
		b, _ := s.collect(collect.Cursor{}, time.Time{})
		// Sin reasoning_tokens, la fila 7 ya no es malformada.
		if len(b.Events) != 5 || b.Events[0].Initiator != nil {
			t.Fatalf("events %d malformed %v", len(b.Events), b.Malformed)
		}
	})
	t.Run("empty database is not read yet", func(t *testing.T) {
		s := newSource(t)
		b, _, err := newCollector().Collect(context.Background(), s.env(), collect.Cursor{}, time.Time{})
		if err != nil || len(b.Events) != 0 {
			t.Fatalf("events %d err %v", len(b.Events), err)
		}
	})
}

func TestMalformedRows(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	_, cur := s.collect(collect.Cursor{}, time.Time{})
	at := t0.Add(2 * time.Hour).Format(time.RFC3339Nano)
	s.exec(`INSERT INTO assistant_usage_events (id, session_id, model, input_tokens, output_tokens, total_nano_aiu, created_at)
		VALUES (20, 'ses_ana_0001', 'm', NULL, 1, 1, ?), (21, 'ses_ana_0001', 'm', 1, 1, NULL, ?),
		(22, 'ses_ana_0001', 'm', 1, 1, -5, ?), (23, 'ses_ana_0001', 'm', 1, 1, 1, 'ayer'),
		(24, 'ses_ana_0001', 'm', 'mucho', 1, 1, ?), (25, '', 'm', 1, 1, 1, ?), (26, 'ses_ana_0001', '', 1, 1, 1, ?)`,
		at, at, at, at, at, at)
	b, _ := s.collect(cur, time.Time{})
	want := map[string]int{malformedTokens: 1, malformedNanoAIU: 1, malformedNegNanoAIU: 1, malformedTime: 1,
		malformedField: 1, malformedSession: 1, malformedModel: 1}
	if !reflect.DeepEqual(b.Malformed, want) || len(b.Events) != 0 || b.Read != 7 {
		t.Fatalf("malformed = %v, events = %d, read = %d", b.Malformed, len(b.Events), b.Read)
	}
}

func TestDetectAndActivity(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	calls := 0
	c := New()
	c.Version = func(context.Context, collect.Env) string { calls++; return "1.0.117" }
	det := c.Detect(s.env())
	if !det.Installed || det.Version != "1.0.117" || len(det.Paths) != 1 {
		t.Fatalf("detect = %+v", det)
	}
	c.Detect(s.env())
	if calls != 1 {
		t.Errorf("copilot --version launched %d times, want cached", calls)
	}
	if c.Detect(collect.Env{UserHome: t.TempDir()}).Installed {
		t.Error("detected without a database")
	}
	// Sin COPILOT_HOME, ~/.copilot.
	home := t.TempDir()
	must(t, os.MkdirAll(filepath.Join(home, ".copilot"), 0o755))
	must(t, os.WriteFile(filepath.Join(home, ".copilot", dbName), nil, 0o600))
	if !c.Detect(collect.Env{UserHome: home}).Installed {
		t.Error("~/.copilot/session-store.db not detected")
	}

	since := t0.Add(10 * time.Minute)
	if c.Activity(s.env(), since) {
		t.Fatal("activity without newer sessions")
	}
	s.exec("UPDATE sessions SET updated_at = ? WHERE id = 'ses_ana_0001'", since.Add(time.Minute).Format(time.RFC3339Nano))
	if !c.Activity(s.env(), since) {
		t.Fatal("no activity with an updated session")
	}
}

func TestParseVersion(t *testing.T) {
	for in, want := range map[string]string{
		"GitHub Copilot CLI 1.0.117.\nRun 'copilot update' to check for updates.\n": "1.0.117",
		"1.0.124-beta.2\n": "1.0.124-beta.2",
		"":                 "",
	} {
		if got := ParseVersion(in); got != want {
			t.Errorf("ParseVersion(%q) = %q, want %q", in, got, want)
		}
	}
}

// secrets están en el contenido de la BD y no pueden salir de ella.
var secrets = []string{"SECRETO-SUMMARY", "SECRETO-PROMPT", "SECRETO-RESPONSE", "SECRETO-DETAILS"}

func TestNoContentReachesEventsCursorSchemaOrFixtures(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	b, cur := s.collect(collect.Cursor{}, time.Time{})
	evs, _ := json.Marshal(b)
	curs, _ := json.Marshal(cur)
	c := newCollector()
	sources, err := c.Schema(context.Background(), s.env())
	must(t, err)
	report, err := schema.Write(t.TempDir(), schema.Report{Tool: Kind, GeneratedAt: reportTime, Sources: sources})
	must(t, err)
	sch, _ := os.ReadFile(report)
	files, err := c.Fixtures(context.Background(), s.env(), t.TempDir())
	if err != nil || len(files) != 1 {
		t.Fatalf("fixtures %v %v", files, err)
	}
	fx, _ := os.ReadFile(files[0])
	for name, out := range map[string]string{"events": string(evs), "cursor": string(curs), "schema": string(sch), "fixtures": string(fx)} {
		for _, sec := range secrets {
			if strings.Contains(out, sec) {
				t.Errorf("%s leaks %q", name, sec)
			}
		}
		if strings.Contains(out, "/home/ana") || strings.Contains(out, "ses_ana_0001") && name != "events" ||
			strings.Contains(out, "hiberus-i50/vw-picking") && name != "events" {
			t.Errorf("%s leaks a path, repo or session id", name)
		}
	}
	if !strings.Contains(string(sch), "assistant_usage_events") {
		t.Errorf("schema lacks structure: %.300s", sch)
	}
	// Los fixtures extraídos siguen sirviendo al recolector.
	fs := newSource(t)
	fs.exec(string(fx))
	fb, _ := fs.collect(collect.Cursor{}, time.Time{})
	if len(fb.Events) != len(b.Events) || !reflect.DeepEqual(fb.Malformed, b.Malformed) {
		t.Errorf("fixtures give %d events (%v), want %d (%v)", len(fb.Events), fb.Malformed, len(b.Events), b.Malformed)
	}
}

// TestQueriesSelectNoContent: las consultas no leen tablas ni columnas con
// texto y row no tiene campos de contenido.
func TestQueriesSelectNoContent(t *testing.T) {
	full := shape{cols: map[string]map[string]bool{
		"assistant_usage_events": {"cache_read_tokens": true, "cache_write_tokens": true, "reasoning_tokens": true,
			"duration_ms": true, "initiator": true, "reasoning_effort": true},
		"sessions": {"branch": true},
	}}
	q := usageQuery(full)
	for _, bad := range []string{"summary", "turns", "checkpoints", "search_index", "token_details_json", "user_message",
		"assistant_response", "repository", "data.db", "*"} {
		if strings.Contains(q, bad) {
			t.Errorf("usage query reads %s", bad)
		}
	}
	if strings.Contains(fixtureSchema, "summary") || strings.Contains(fixtureSchema, "token_details_json") {
		t.Error("fixture schema carries content columns")
	}
	tp := reflect.TypeOf(row{})
	for i := range tp.NumField() {
		n := strings.ToLower(tp.Field(i).Name)
		for _, bad := range []string{"content", "text", "summary", "title", "message", "prompt", "details"} {
			if strings.Contains(n, bad) {
				t.Errorf("row.%s looks like content", tp.Field(i).Name)
			}
		}
	}
}

// TestRealDatabase pasa el recolector por la BD de esta máquina, si la hay
// (FORGE_TEST_REAL_COPILOT=1): solo recuentos.
func TestRealDatabase(t *testing.T) {
	if os.Getenv("FORGE_TEST_REAL_COPILOT") == "" {
		t.Skip("set FORGE_TEST_REAL_COPILOT=1 to read ~/.copilot/session-store.db")
	}
	home, err := os.UserHomeDir()
	must(t, err)
	env := collect.Env{UserHome: home, Getenv: os.Getenv}
	c := New()
	if !c.Detect(env).Installed {
		t.Skip("no Copilot CLI database")
	}
	b, cur, err := c.Collect(context.Background(), env, collect.Cursor{}, time.Time{})
	must(t, err)
	t.Logf("version %s: %d events, %d read, malformed %v", c.Detect(env).Version, len(b.Events), b.Read, b.Malformed)
	if b2, _, _ := c.Collect(context.Background(), env, cur, time.Time{}); len(b2.Events) != 0 {
		t.Errorf("second pass re-read %d events", len(b2.Events))
	}
}

// reportTime es la fecha fija de los informes de esquema de los tests: con
// time.Now() la búsqueda de valores fallaba si la hora contenía sus dígitos.
var reportTime = time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
