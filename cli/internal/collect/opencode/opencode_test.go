package opencode

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/schema"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

// t0 es el inicio de la sesión escrita a mano (2026-12-01T09:00:00Z).
var t0 = time.UnixMilli(1764579600000).UTC()

// fakeGit resuelve cualquier ruta al repo de la sesión de Ana.
type fakeGit struct{}

func (fakeGit) Resolve(_ context.Context, path string) (gitctx.Context, error) {
	p, kind := gitctx.NormalizePath(path, "/home/ana")
	return gitctx.Context{Repo: "github.com/hiberus-i50/vw-picking", Path: p, PathKind: kind}, nil
}

// source es una carpeta de datos de opencode (XDG_DATA_HOME) con una BD
// creada desde un fixture SQL.
type source struct {
	t    *testing.T
	data string // XDG_DATA_HOME
	path string // <data>/opencode/<name>
	db   *sql.DB
	vars map[string]string
}

func newSource(t *testing.T, fixtures ...string) *source {
	t.Helper()
	return newSourceNamed(t, "opencode.db", fixtures...)
}

func newSourceNamed(t *testing.T, name string, fixtures ...string) *source {
	t.Helper()
	data := t.TempDir()
	s := &source{t: t, data: data, path: filepath.Join(data, "opencode", name)}
	s.vars = map[string]string{"XDG_DATA_HOME": data}
	must(t, os.MkdirAll(filepath.Dir(s.path), 0o755))
	s.reopen()
	for _, f := range fixtures {
		raw, err := os.ReadFile(filepath.Join("testdata", f))
		must(t, err)
		s.exec(string(raw))
	}
	return s
}

func (s *source) reopen() {
	db, err := sql.Open("sqlite", "file:"+s.path+"?_pragma=journal_mode(wal)")
	must(s.t, err)
	db.SetMaxOpenConns(1)
	must(s.t, db.Ping()) // crea el fichero, aunque quede sin tablas
	s.t.Cleanup(func() { _ = db.Close() })
	s.db = db
}

func (s *source) exec(q string, args ...any) {
	s.t.Helper()
	if _, err := s.db.Exec(q, args...); err != nil {
		s.t.Fatalf("exec: %v", err)
	}
}

func (s *source) env() collect.Env {
	return collect.Env{
		UserHome: "/home/ana",
		Getenv:   func(k string) string { return s.vars[k] },
		Git:      fakeGit{},
	}
}

func (s *source) collect(cur collect.Cursor, since time.Time) (collect.Batch, collect.Cursor) {
	s.t.Helper()
	b, next, err := New().Collect(context.Background(), s.env(), cur, since)
	if err != nil {
		s.t.Fatal(err)
	}
	return b, next
}

// insert añade una fila a session_message.
func (s *source) insert(id, session, typ string, seq int, created, updated time.Time, data string) {
	s.t.Helper()
	s.exec("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)", id, session, typ, seq,
		created.UnixMilli(), updated.UnixMilli(), data)
}

func assistantData(start, end time.Time) string {
	return fmt.Sprintf(`{"model":{"providerID":"litellm","id":"glm-5.3","variant":"default"},`+
		`"tokens":{"input":10,"output":5,"reasoning":0,"cache":{"read":0,"write":0}},"cost":0.001,`+
		`"time":{"created":%d,"completed":%d}}`, start.UnixMilli(), end.UnixMilli())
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

func id(t *testing.T, msg string) string {
	t.Helper()
	v, err := event.ID(Kind, msg)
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
	if len(b.Malformed) != 0 {
		t.Fatalf("malformed = %v", b.Malformed)
	}
	got := byID(b.Events)
	if len(got) != 6 || b.Read != 6 {
		t.Fatalf("events = %d, read = %d; want 6 (01–04, 06, 07: sin la incompleta ni el error)", len(got), b.Read)
	}
	e := got[id(t, "msg_ana_01")]
	want := event.Tokens{Input: 1200, Output: 300, Reasoning: 80, CacheRead: 5000, CacheWrite5M: 400}
	if e.Tokens != want {
		t.Errorf("tokens = %+v, want %+v (output sin reasoning, D111)", e.Tokens, want)
	}
	if !e.OccurredAt.Equal(t0.Add(4*time.Second)) || e.DurationMs == nil || *e.DurationMs != 3000 {
		t.Errorf("occurredAt = %v, duration = %v", e.OccurredAt, e.DurationMs)
	}
	if e.Provider.Raw != "github-copilot" || e.Model.Raw != "claude-sonnet-4.5" {
		t.Errorf("provider/model = %s/%s", e.Provider.Raw, e.Model.Raw)
	}
	if e.Reported.CostUSD == nil || *e.Reported.CostUSD != 0.25 || e.Reported.Credits == nil || *e.Reported.Credits != 25 {
		t.Errorf("reported = %v/%v, want 0.25 USD and 25 credits (D101)", e.Reported.CostUSD, e.Reported.Credits)
	}
	if e.Initiator == nil || e.Initiator.Value != "user" || e.Effort == nil || e.Effort.Value != "high" {
		t.Errorf("initiator/effort = %v/%v", e.Initiator, e.Effort)
	}
	if str(e.Tool.Version) != "2.4.3" || e.Session.ExternalID != "ses_ana_0001" || e.Session.ParentExternalID != nil {
		t.Errorf("tool/session = %s %+v", str(e.Tool.Version), e.Session)
	}
	if str(e.Context.Path) != "~/dev/vw-picking" || str(e.Context.Repo) != "github.com/hiberus-i50/vw-picking" ||
		e.Context.Branch != nil || e.ContextLimit != nil {
		t.Errorf("context = %s %s %s, limit %v", str(e.Context.Path), str(e.Context.Repo), str(e.Context.Branch), e.ContextLimit)
	}

	// Coste 0: se envía tal cual y sin créditos; variant default → effort nulo.
	e = got[id(t, "msg_ana_02")]
	if e.Reported.CostUSD == nil || *e.Reported.CostUSD != 0 || e.Reported.Credits != nil || e.Effort != nil ||
		e.Initiator.Value != "agent" {
		t.Errorf("msg_ana_02: cost %v credits %v effort %v initiator %v", e.Reported.CostUSD, e.Reported.Credits, e.Effort, e.Initiator)
	}
	// Tras un aviso synthetic, la llamada es del agente (D113).
	if e := got[id(t, "msg_ana_03")]; e.Initiator.Value != "agent" || e.Effort.Value != "low" {
		t.Errorf("after synthetic: %v %v", e.Initiator, e.Effort)
	}
	// Una fila de estado (agent-switched) entre user y assistant no rompe el turno;
	// github-copilot con coste 0 no lleva créditos (D101).
	if e := got[id(t, "msg_ana_04")]; e.Initiator.Value != "user" || e.Reported.Credits != nil {
		t.Errorf("msg_ana_04: %v credits %v", e.Initiator, e.Reported.Credits)
	}
	// La compactación cuesta y no guarda $.time.completed: occurredAt = su inicio.
	e = got[id(t, "msg_ana_06")]
	if e.Initiator.Value != "compaction" || *e.Reported.CostUSD != 0.004 || e.Tokens.Input != 8000 ||
		!e.OccurredAt.Equal(t0.Add(70*time.Second)) || e.DurationMs != nil {
		t.Errorf("compaction: %v %v %+v %v %v", e.Initiator, *e.Reported.CostUSD, e.Tokens, e.OccurredAt, e.DurationMs)
	}
	// Subagente en sesión hija, con su padre (D109).
	e = got[id(t, "msg_ana_07")]
	if e.Initiator.Value != "subagent" || str(e.Session.ParentExternalID) != "ses_ana_0001" || e.Session.ExternalID != "ses_ana_0002" {
		t.Errorf("subagent: %v %+v", e.Initiator, e.Session)
	}
}

func TestAutomationMessageDoesNotOpenATurn(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	_, cur := s.collect(collect.Cursor{}, time.Time{})
	at := t0.Add(3 * time.Hour)
	s.insert("msg_auto_u", "ses_ana_0001", "user", 50, at, at,
		`{"text":"x","metadata":{"automation":{"id":"a","name":"n","run":1}},"time":{"created":1}}`)
	s.insert("msg_auto_a", "ses_ana_0001", "assistant", 51, at, at.Add(time.Second), assistantData(at, at.Add(time.Second)))
	b, _ := s.collect(cur, time.Time{})
	if len(b.Events) != 1 || b.Events[0].Initiator.Value != "agent" {
		t.Fatalf("after an automation message: %+v", b.Events)
	}
}

func TestProbeSessions(t *testing.T) {
	s := newSource(t, "opencode.sql")
	b, _ := s.collect(collect.Cursor{}, time.Time{})
	if len(b.Malformed) != 0 {
		t.Fatalf("malformed = %v", b.Malformed)
	}
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC).Add(24 * time.Hour)
	count := map[string]int{}
	for i := range b.Events {
		e := &b.Events[i]
		e.DeviceID = "0193f2a1-7c4e-7b2a-9d3f-5e6a7b8c9d0e"
		if reason := collect.Check(e, now, time.Hour); reason != "" {
			t.Fatalf("%s fails %s", e.EventID, reason)
		}
		count[fmt.Sprint(e.Initiator.Value)]++
		if str(e.Tool.Version) != "2.4.3" || e.Provider.Raw != "litellm" || e.Reported.CostUSD == nil || *e.Reported.CostUSD <= 0 {
			t.Errorf("%s: version %s provider %s cost %v", e.EventID, str(e.Tool.Version), e.Provider.Raw, e.Reported.CostUSD)
		}
	}
	// Cada fila user abre una llamada (sonda turns) y cada compactación
	// pedida deja una fila compaction con su coste (sonda compaction).
	var users, compactions, calls int
	must(t, s.db.QueryRow(`SELECT sum(type = 'user'), sum(type = 'compaction'), sum(type IN ('assistant', 'compaction'))
		FROM session_message`).Scan(&users, &compactions, &calls))
	if count["user"] != users || count["compaction"] != compactions || len(b.Events) != calls || b.Read != calls {
		t.Errorf("initiators = %v, events = %d; want %d user, %d compaction, %d calls", count, len(b.Events), users, compactions, calls)
	}
}

func TestOpenAIProbe(t *testing.T) {
	s := newSource(t, "opencode-openai.sql")
	b, cur := s.collect(collect.Cursor{}, time.Time{})
	got := byID(b.Events)
	if len(got) != 6 || b.Read != 6 || len(b.Malformed) != 0 {
		t.Fatalf("events %d, read %d, malformed %v", len(got), b.Read, b.Malformed)
	}
	for msg, initiator := range map[string]string{
		"root-7": "user", "root-17": "user", "root-28": "agent", "root-37": "agent",
		"root-47": "compaction", "child-5": "subagent",
	} {
		e := got[id(t, msg)]
		if e.Provider.Raw != "openai" || e.Model.Raw != "gpt-6-luna" || str(e.Tool.Version) != "2.5.1" ||
			e.Initiator == nil || e.Initiator.Value != initiator || e.Effort == nil || e.Effort.Value != "low" ||
			e.Reported.CostUSD == nil || *e.Reported.CostUSD != 0 || e.Reported.Credits != nil {
			t.Fatalf("unexpected metadata for %s: %+v", msg, e)
		}
	}
	child := got[id(t, "child-5")]
	if child.Session.ExternalID != "child" || str(child.Session.ParentExternalID) != "root" {
		t.Fatal(child.Session)
	}
	compact := got[id(t, "root-47")]
	if compact.Tokens != (event.Tokens{Input: 5351, Output: 155}) ||
		!compact.OccurredAt.Equal(time.UnixMilli(1797242463219)) || compact.DurationMs != nil {
		t.Fatal(compact)
	}
	// La misma llamada con caché y razonamiento se ingiere en el test de PostgreSQL.
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "contracts", "examples", "valid", "opencode-openai.json"))
	must(t, err)
	var want event.UsageEvent
	must(t, json.Unmarshal(raw, &want))
	call := got[id(t, "root-17")]
	call.DeviceID = want.DeviceID
	if !reflect.DeepEqual(call, want) {
		t.Fatalf("OpenAI event differs from contract example: %+v", call)
	}
	if next, _ := s.collect(cur, time.Time{}); next.Read != 0 {
		t.Fatal("duplicate calls on incremental read")
	}
}

func TestEventIDStableAndFromMessageID(t *testing.T) {
	s := newSource(t, "opencode.sql", "handwritten.sql")
	a, _ := s.collect(collect.Cursor{}, time.Time{})
	b, _ := s.collect(collect.Cursor{}, time.Time{})
	if len(a.Events) == 0 || len(a.Events) != len(b.Events) {
		t.Fatalf("passes differ: %d vs %d", len(a.Events), len(b.Events))
	}
	for i := range a.Events {
		if a.Events[i].EventID != b.Events[i].EventID {
			t.Fatalf("eventId changed between passes")
		}
	}
	if _, ok := byID(a.Events)[id(t, "msg_ana_01")]; !ok {
		t.Error(`eventId is not hash("opencode", session_message.id)`)
	}
}

func TestCursorReadsEachCallOnceAndPicksUpLateCompletions(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	_, cur := s.collect(collect.Cursor{}, time.Time{})
	if b, _ := s.collect(cur, time.Time{}); len(b.Events) != 0 || b.Read != 0 {
		t.Fatalf("second pass re-read %d events", len(b.Events))
	}
	// La fila sin completar de la sesión de Ana termina más tarde.
	end := t0.Add(2 * time.Hour)
	s.exec("UPDATE session_message SET data = ?, time_updated = ? WHERE id = 'msg_ana_05'",
		assistantData(t0.Add(64*time.Second), end), end.UnixMilli())
	// Y llega una llamada nueva en el mismo milisegundo que la anterior.
	s.insert("msg_ana_08", "ses_ana_0001", "assistant", 13, end.Add(-time.Second), end, assistantData(end.Add(-time.Second), end))
	b, cur := s.collect(cur, time.Time{})
	got := byID(b.Events)
	if len(got) != 2 || got[id(t, "msg_ana_05")].EventID == "" || got[id(t, "msg_ana_08")].EventID == "" {
		t.Fatalf("late completion: %d events", len(got))
	}
	// Otra en el mismo milisegundo, escrita después de la pasada: se lee una vez.
	s.insert("msg_ana_09", "ses_ana_0001", "assistant", 14, end.Add(-time.Second), end, assistantData(end.Add(-time.Second), end))
	b, cur = s.collect(cur, time.Time{})
	if len(b.Events) != 1 || b.Events[0].EventID != id(t, "msg_ana_09") {
		t.Fatalf("same-millisecond row: %d events", len(b.Events))
	}
	if b, _ := s.collect(cur, time.Time{}); len(b.Events) != 0 {
		t.Fatalf("re-read %d events", len(b.Events))
	}
}

func TestAbandonedRowOutsideTheWindowIsNotRead(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	_, cur := s.collect(collect.Cursor{}, time.Time{})
	// Una llamada nueva mueve la marca de agua dos días después.
	later := t0.Add(48 * time.Hour)
	s.insert("msg_ana_10", "ses_ana_0001", "assistant", 15, later, later, assistantData(later, later))
	_, cur = s.collect(cur, time.Time{})
	// La fila abandonada (creada hace más de 24 h) se completa ahora: no se lee.
	end := later.Add(time.Minute)
	s.exec("UPDATE session_message SET data = ?, time_updated = ? WHERE id = 'msg_ana_05'",
		assistantData(t0.Add(64*time.Second), end), end.UnixMilli())
	if b, _ := s.collect(cur, time.Time{}); len(b.Events) != 0 {
		t.Fatalf("abandoned row read: %d events", len(b.Events))
	}
}

func TestSinceIsTheFloor(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	b, _ := s.collect(collect.Cursor{}, t0.Add(30*time.Second))
	if len(b.Events) != 2 { // msg_ana_04 y la compactación
		t.Fatalf("events since floor = %d", len(b.Events))
	}
	for _, e := range b.Events {
		if e.OccurredAt.Before(t0.Add(30 * time.Second)) {
			t.Errorf("event before since: %v", e.OccurredAt)
		}
	}
}

func TestRecreatedDatabaseIsReadFromScratch(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	_, cur := s.collect(collect.Cursor{}, time.Time{})
	must(t, s.db.Close())
	for _, suffix := range []string{"-wal", "-shm"} {
		_ = os.Remove(s.path + suffix)
	}
	// opencode borra la BD y la crea de nuevo (otro fichero, mismo nombre).
	fresh := newSource(t, "handwritten.sql")
	must(t, fresh.db.Close())
	must(t, os.Rename(fresh.path, s.path))
	if b, _ := s.collect(cur, time.Time{}); len(b.Events) == 0 {
		t.Fatal("recreated database not re-read")
	}
}

func TestV1OnlyDatabase(t *testing.T) {
	s := newSource(t, "opencode-v1.sql")
	b, _ := s.collect(collect.Cursor{}, time.Time{})
	if len(b.Malformed) != 0 || len(b.Events) == 0 {
		t.Fatalf("events = %d, malformed = %v", len(b.Events), b.Malformed)
	}
	count := map[string]int{}
	for _, e := range b.Events {
		count[fmt.Sprint(e.Initiator.Value)]++
		if v := str(e.Tool.Version); !strings.HasPrefix(v, "1.") {
			t.Errorf("tool.version = %s", v)
		}
		if e.Initiator.Value == "subagent" && e.Session.ParentExternalID == nil {
			t.Error("v1 subagent without parent")
		}
	}
	if count["user"] == 0 || count["subagent"] == 0 {
		t.Errorf("initiators = %v", count)
	}
	// Compactación de v1: un assistant con $.summary = true.
	s.exec(`INSERT INTO message VALUES ('msg_v1_compact', 'ses_v1_root', ?, ?, ?)`,
		t0.UnixMilli(), t0.UnixMilli(), `{"role":"assistant","summary":true,"providerID":"litellm","modelID":"m",`+
			`"tokens":{"input":1,"output":1,"reasoning":0,"cache":{"read":0,"write":0}},"cost":0,"time":{"created":1,"completed":`+
			fmt.Sprint(t0.UnixMilli())+`}}`)
	b, _ = s.collect(collect.Cursor{}, time.Time{})
	if e := byID(b.Events)[id(t, "msg_v1_compact")]; e.Initiator == nil || e.Initiator.Value != "compaction" {
		t.Errorf("v1 compaction = %+v", e.Initiator)
	}
}

func TestStructure(t *testing.T) {
	t.Run("no database is a format error", func(t *testing.T) {
		env := collect.Env{UserHome: t.TempDir()}
		_, _, err := New().Collect(context.Background(), env, collect.Cursor{}, time.Time{})
		if !errors.Is(err, collect.ErrFormat) {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("missing column is a format error", func(t *testing.T) {
		s := newSource(t, "handwritten.sql")
		s.exec("ALTER TABLE session_v2 DROP COLUMN parent_id")
		_, _, err := New().Collect(context.Background(), s.env(), collect.Cursor{}, time.Time{})
		if !errors.Is(err, collect.ErrFormat) || !strings.Contains(err.Error(), "session_v2.parent_id") {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("unknown tables are a format error", func(t *testing.T) {
		s := newSource(t)
		s.exec("CREATE TABLE conversation (id TEXT)")
		_, _, err := New().Collect(context.Background(), s.env(), collect.Cursor{}, time.Time{})
		if !errors.Is(err, collect.ErrFormat) {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("empty database is not read yet", func(t *testing.T) {
		s := newSource(t)
		b, _, err := New().Collect(context.Background(), s.env(), collect.Cursor{}, time.Time{})
		if err != nil || len(b.Events) != 0 {
			t.Fatalf("events %d err %v", len(b.Events), err)
		}
	})
}

func TestMalformedRows(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	_, cur := s.collect(collect.Cursor{}, time.Time{})
	at := t0.Add(3 * time.Hour)
	s.insert("bad_model", "ses_ana_0001", "assistant", 20, at, at,
		fmt.Sprintf(`{"tokens":{"input":1,"output":1},"cost":0,"time":{"created":%d,"completed":%d}}`, at.UnixMilli(), at.UnixMilli()))
	s.insert("bad_tokens", "ses_ana_0001", "assistant", 21, at, at,
		fmt.Sprintf(`{"model":{"providerID":"litellm","id":"m"},"tokens":{"in":1},"cost":0,"time":{"created":%d,"completed":%d}}`, at.UnixMilli(), at.UnixMilli()))
	s.insert("bad_number", "ses_ana_0001", "assistant", 22, at, at,
		fmt.Sprintf(`{"model":{"providerID":"litellm","id":"m"},"tokens":{"input":1.5,"output":1},"cost":0,"time":{"created":%d,"completed":%d}}`, at.UnixMilli(), at.UnixMilli()))
	s.insert("negative_cost", "ses_ana_0001", "assistant", 23, at, at,
		fmt.Sprintf(`{"model":{"providerID":"litellm","id":"m"},"tokens":{"input":1,"output":1},"cost":-1,"time":{"created":%d,"completed":%d}}`, at.UnixMilli(), at.UnixMilli()))
	b, _ := s.collect(cur, time.Time{})
	want := map[string]int{malformedModel: 1, malformedTokens: 1, malformedField: 1}
	if !reflect.DeepEqual(b.Malformed, want) || len(b.Events) != 1 || b.Read != 4 {
		t.Fatalf("malformed = %v, events = %d, read = %d", b.Malformed, len(b.Events), b.Read)
	}
	// El coste negativo lo descarta la comprobación común del ejecutor.
	if collect.Check(&b.Events[0], at.Add(time.Hour), time.Hour) != collect.MalformedNegativeCost {
		t.Error("negative cost passes the sanity checks")
	}
}

func TestDatabaseDiscovery(t *testing.T) {
	s := newSourceNamed(t, "opencode-beta.db", "opencode.sql")
	other := filepath.Join(t.TempDir(), "custom.db")
	raw, err := os.ReadFile(filepath.Join("testdata", "opencode-v1.sql"))
	must(t, err)
	db, err := sql.Open("sqlite", "file:"+other)
	must(t, err)
	_, err = db.Exec(string(raw))
	must(t, err)
	must(t, db.Close())
	s.vars[DBEnv] = other
	det := New().Detect(s.env())
	if !det.Installed || len(det.Paths) != 2 || det.Version != "2.4.3" {
		t.Fatalf("detect = %+v", det)
	}
	b, cur := s.collect(collect.Cursor{}, time.Time{})
	if len(cur.Files) != 2 {
		t.Fatalf("cursor per database = %d", len(cur.Files))
	}
	v1, v2 := 0, 0
	for _, e := range b.Events {
		if strings.HasPrefix(str(e.Tool.Version), "1.") {
			v1++
		} else {
			v2++
		}
	}
	if v1 == 0 || v2 == 0 {
		t.Errorf("events from both databases: v1-ish %d, v2 %d", v1, v2)
	}
	if New().Detect(collect.Env{UserHome: t.TempDir()}).Installed {
		t.Error("detected without a database")
	}
}

func TestActivity(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	since := t0.Add(time.Hour)
	if New().Activity(s.env(), since) {
		t.Fatal("activity without new user rows")
	}
	s.insert("msg_new_user", "ses_ana_0001", "user", 30, since.Add(time.Minute), since.Add(time.Minute), `{}`)
	if !New().Activity(s.env(), since) {
		t.Fatal("no activity with a new user row")
	}
}

// TestRenamedCompletedPathPausesAsActiveWithoutData: si opencode renombra
// $.time.completed, la consulta devuelve 0 filas sin error; con la fuente
// activa, el ejecutor retiene el cursor y pausa a las 24 h (D104).
func TestRenamedCompletedPathPausesAsActiveWithoutData(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	db, err := statedb.Open(context.Background(), filepath.Join(t.TempDir(), "state.db"))
	must(t, err)
	t.Cleanup(func() { _ = db.Close() })
	now := t0.Add(time.Hour)
	runner := collect.NewRunner(db, s.env(), collect.DefaultPolicy(), slog.New(slog.NewTextHandler(io.Discard, nil)))
	runner.SetClock(func() time.Time { return now })
	var queued int
	pass := func() collect.Outcome {
		out, err := runner.Run(context.Background(), New(), "0193f2a1-7c4e-7b2a-9d3f-5e6a7b8c9d0e",
			func(_ context.Context, _ *sql.Tx, evs []event.UsageEvent) error { queued += len(evs); return nil })
		must(t, err)
		return out
	}
	first := pass()
	if first.Status != collect.StatusOK || first.Events == 0 {
		t.Fatalf("first pass: %+v", first)
	}
	cursor := func() string {
		cur, _, _, err := collect.LoadCursor(context.Background(), db, Kind)
		must(t, err)
		raw, _ := json.Marshal(cur)
		return string(raw)
	}
	start := cursor()

	// Una versión nueva escribe $.time.finished en vez de $.time.completed.
	write := func(n int) {
		at := now
		s.insert(fmt.Sprintf("msg_u_%d", n), "ses_ana_0001", "user", 100+2*n, at, at, `{}`)
		s.insert(fmt.Sprintf("msg_a_%d", n), "ses_ana_0001", "assistant", 101+2*n, at, at.Add(time.Second),
			strings.Replace(assistantData(at, at.Add(time.Second)), `"completed"`, `"finished"`, 1))
	}
	now = now.Add(time.Minute)
	write(1)
	if out := pass(); out.Status != collect.StatusOK || !out.Held {
		t.Fatalf("first quiet pass: %+v", out)
	}
	now = now.Add(23 * time.Hour)
	write(2)
	if out := pass(); out.Status != collect.StatusOK {
		t.Fatalf("paused before 24h: %+v", out)
	}
	now = now.Add(time.Hour)
	out := pass()
	if out.Status != collect.StatusPaused || out.Reason != collect.ReasonActiveWithoutData {
		t.Fatalf("after 24h: %+v", out)
	}
	if cursor() != start || queued != first.Events {
		t.Fatal("cursor moved or events queued while the source was not understood")
	}
}

// secrets están en el contenido de la BD y no pueden salir de ella.
var secrets = []string{"SECRETO-CONTENT", "SECRETO-SUMMARY", "SECRETO-TEXT", "SECRETO-ERROR", "SECRETO-TITLE", "SECRETO-V1"}

func TestNoContentReachesEventsCursorSchemaOrFixtures(t *testing.T) {
	s := newSource(t, "handwritten.sql")
	s.exec("ALTER TABLE session_v2 ADD COLUMN title TEXT")
	s.exec("UPDATE session_v2 SET title = 'SECRETO-TITLE'")
	s.exec(`CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)`)
	s.exec(`INSERT INTO message VALUES ('v1', 's', 1, 1, '{"role":"user","summary":{"title":"SECRETO-V1"},"text":"SECRETO-V1"}')`)
	at := t0.Add(2 * time.Hour)
	data := strings.TrimSuffix(assistantData(at, at), "}") +
		`,"content":[{"type":"text","text":"SECRETO-CONTENT"}],"summary":"SECRETO-SUMMARY","text":"SECRETO-TEXT","error":{"message":"SECRETO-ERROR"}}`
	s.insert("msg_secret", "ses_ana_0001", "assistant", 40, at, at, data)
	s.insert("msg_secret_c", "ses_ana_0001", "compaction", 41, at, at,
		`{"status":"completed","summary":"SECRETO-SUMMARY","model":{"providerID":"litellm","id":"m"},"tokens":{"input":1,"output":1},"cost":0,"time":{"created":`+fmt.Sprint(at.UnixMilli())+`}}`)

	b, cur := s.collect(collect.Cursor{}, time.Time{})
	if _, ok := byID(b.Events)[id(t, "msg_secret")]; !ok {
		t.Fatal("row with content not translated")
	}
	evs, _ := json.Marshal(b)
	curs, _ := json.Marshal(cur)
	sources, err := New().Schema(context.Background(), s.env())
	must(t, err)
	report, err := schema.Write(t.TempDir(), schema.Report{Tool: Kind, GeneratedAt: reportTime, Sources: sources})
	must(t, err)
	sch, _ := os.ReadFile(report)
	fdir := t.TempDir()
	files, err := New().Fixtures(context.Background(), s.env(), fdir)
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
		if strings.Contains(out, "/home/ana") || strings.Contains(out, "ses_ana_0001") && name != "events" {
			t.Errorf("%s leaks a path or session id", name)
		}
	}
	if !strings.Contains(string(sch), "session_message") || !strings.Contains(string(sch), "tokens") {
		t.Errorf("schema lacks structure: %.300s", sch)
	}

	// Los fixtures extraídos siguen sirviendo al recolector.
	fs := newSource(t)
	fs.exec(string(fx))
	fb, _ := fs.collect(collect.Cursor{}, time.Time{})
	if len(fb.Events) != len(b.Events) || len(fb.Malformed) != 0 {
		t.Errorf("fixtures give %d events (%v), want %d", len(fb.Events), fb.Malformed, len(b.Events))
	}
}

// TestQueriesSelectNoContent: las consultas no sacan ninguna ruta de texto y
// row no tiene campos de contenido.
func TestQueriesSelectNoContent(t *testing.T) {
	for name, q := range map[string]string{"v2": v2Query, "v1": v1Query} {
		for _, path := range []string{"$.content", "$.text", "$.error", "$.title", "json_extract(m.data, '$.summary')", "s.title", "$.parts"} {
			if strings.Contains(q, path) {
				t.Errorf("%s query reads %s", name, path)
			}
		}
	}
	tp := reflect.TypeOf(row{})
	for i := range tp.NumField() {
		n := strings.ToLower(tp.Field(i).Name)
		for _, bad := range []string{"content", "text", "summary", "title", "error", "prompt"} {
			if strings.Contains(n, bad) {
				t.Errorf("row.%s looks like content", tp.Field(i).Name)
			}
		}
	}
}

// reportTime es la fecha fija de los informes de esquema de los tests: con
// time.Now() la búsqueda de valores fallaba si la hora contenía sus dígitos.
var reportTime = time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
