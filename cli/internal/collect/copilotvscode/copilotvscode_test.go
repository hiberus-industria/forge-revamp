package copilotvscode_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/collect/copilotvscode"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// Fecha de los fixtures reales (2026-12-10) y una hora después.
var (
	fixtureDay = time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	afterAll   = time.Date(2026, 12, 10, 13, 0, 0, 0, time.UTC)
)

// setup es un ~/forge temporal con el fichero OTEL y el workspaceStorage de
// testdata.
type setup struct {
	t     *testing.T
	forge string
	env   collect.Env
	c     *copilotvscode.Collector
	now   time.Time
}

func newSetup(t *testing.T, goos, distro string) *setup {
	t.Helper()
	s := &setup{t: t, forge: t.TempDir(), now: afterAll}
	s.env = collect.Env{UserHome: "/home/anon", ForgeHome: s.forge, GOOS: goos, Getenv: func(k string) string {
		if k == "WSL_DISTRO_NAME" {
			return distro
		}
		return ""
	}}
	s.c = copilotvscode.New()
	s.c.Now = func() time.Time { return s.now }
	s.c.StorageRoots = func(collect.Env) []string { return []string{filepath.Join("testdata", "workspaceStorage")} }
	s.c.VersionFiles = func(collect.Env) []string { return nil }
	must(t, os.MkdirAll(filepath.Dir(s.path()), 0o755))
	return s
}

func (s *setup) path() string { return copilotvscode.File(s.forge) }

func (s *setup) copyFixture(name string) {
	s.t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", name, "copilot-chat.jsonl"))
	must(s.t, err)
	must(s.t, os.WriteFile(s.path(), raw, 0o644))
}

func (s *setup) append(lines ...string) {
	s.t.Helper()
	f, err := os.OpenFile(s.path(), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	must(s.t, err)
	for _, l := range lines {
		_, err = f.WriteString(l + "\n")
		must(s.t, err)
	}
	must(s.t, f.Close())
}

func (s *setup) collect(cur collect.Cursor) (collect.Batch, collect.Cursor) {
	s.t.Helper()
	b, next, err := s.c.Collect(context.Background(), s.env, cur, fixtureDay)
	must(s.t, err)
	return b, next
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func str(p *string) string {
	if p == nil {
		return "<nil>"
	}
	return *p
}

func initiator(e event.UsageEvent) string {
	if e.Initiator == nil {
		return "<nil>"
	}
	return fmt.Sprint(e.Initiator.Value)
}

func TestWSLFixture(t *testing.T) {
	s := newSetup(t, "linux", "forge-distro")
	s.copyFixture("wsl")
	b, _ := s.collect(collect.Cursor{})
	if len(b.Malformed) != 0 || b.Read != 3 || len(b.Events) != 3 {
		t.Fatalf("read=%d malformed=%v events=%d", b.Read, b.Malformed, len(b.Events))
	}
	// Dos turnos: «hola» (1 llamada) y una pregunta con una herramienta (2).
	// Las llamadas auxiliares a coste 0 (title, progressMessages,
	// summarizeVirtualTools) y las de NES no salen.
	want := []struct {
		tokens    event.Tokens
		credits   float64
		initiator string
	}{
		{event.Tokens{Input: 26758, Output: 13, CacheRead: 7680}, 0.1241595, "user"},
		{event.Tokens{Input: 7138, Output: 35, CacheRead: 34304}, 0.0483453, "user"},
		{event.Tokens{Input: 1057, Output: 30, CacheRead: 40448}, 0.0236331, "agent"},
	}
	for i, w := range want {
		e := b.Events[i]
		if e.Tokens != w.tokens || *e.Reported.Credits != w.credits || e.Reported.CostUSD != nil || initiator(e) != w.initiator {
			t.Errorf("event %d: tokens=%+v credits=%v initiator=%s", i, e.Tokens, *e.Reported.Credits, initiator(e))
		}
		if e.Tool.Kind != "copilot_vscode" || str(e.Tool.Version) != "0.78.0" || e.Provider.Raw != "github-copilot" ||
			e.Model.Raw != "mai-code-2-flash" || e.Session.ExternalID != "anon-5a97c2eb24f12238" || e.Session.ParentExternalID != nil {
			t.Errorf("event %d: %+v %+v %+v %+v %+v", i, e.Tool, e.Provider, e.Model, e.Session, e.Tool.Version)
		}
		if e.ContextLimit == nil || *e.ContextLimit != 921997 || e.Effort == nil || e.Effort.Value != "medium" {
			t.Errorf("event %d: contextLimit=%v effort=%v", i, e.ContextLimit, e.Effort)
		}
		// Carpeta desde workspaceStorage (Remote-WSL de la misma distro) y
		// rama del invoke_agent raíz.
		if str(e.Context.Path) != "~/repo" || str(e.Context.Branch) != "anon-eca6a20ab4ced513" {
			t.Errorf("event %d: context %s %s", i, str(e.Context.Path), str(e.Context.Branch))
		}
		e.DeviceID = "0193f2a1-7c4e-7b2a-9d3f-5e6a7b8c9d0e"
		if r := translate.Check(&e, afterAll, time.Hour); r != "" {
			t.Errorf("event %d: sanity %s", i, r)
		}
	}
}

func TestWindowsFixture(t *testing.T) {
	s := newSetup(t, "windows", "")
	s.copyFixture("windows")
	b, _ := s.collect(collect.Cursor{})
	if len(b.Malformed) != 0 || len(b.Events) != 1 {
		t.Fatalf("malformed=%v events=%d", b.Malformed, len(b.Events))
	}
	e := b.Events[0]
	if e.Tokens != (event.Tokens{Input: 24104, Output: 12, CacheRead: 7680}) || initiator(e) != "user" {
		t.Fatalf("event = %+v %s", e.Tokens, initiator(e))
	}
	// file:///c%3A/Users/anon/… → C:\Users\anon\… → ~/… (sin usuario).
	if str(e.Context.Path) != "~/forge-probe" || e.Context.PathKind == nil || e.Context.PathKind.Value != "windows" {
		t.Fatalf("context = %s %v", str(e.Context.Path), e.Context.PathKind)
	}
}

func TestRemoteFolderOfAnotherDistroIsNotLocal(t *testing.T) {
	s := newSetup(t, "linux", "Other-Distro")
	s.copyFixture("wsl")
	b, _ := s.collect(collect.Cursor{})
	for _, e := range b.Events {
		if e.Context.Path != nil {
			t.Fatalf("path from another distro: %s", *e.Context.Path)
		}
	}
}

func TestLocalPath(t *testing.T) {
	env := func(goos, distro string) collect.Env {
		return collect.Env{GOOS: goos, Getenv: func(k string) string {
			if k == "WSL_DISTRO_NAME" {
				return distro
			}
			return ""
		}}
	}
	cases := []struct {
		env  collect.Env
		uri  string
		want string
	}{
		{env("linux", ""), "file:///home/u/repo%20x", "/home/u/repo x"},
		{env("darwin", ""), "file:///Users/u/repo", "/Users/u/repo"},
		{env("windows", ""), "file:///c%3A/Users/u/repo", `C:\Users\u\repo`},
		{env("linux", "Ubuntu-22.04"), "file:///c%3A/Users/u/repo", "/mnt/c/Users/u/repo"},
		{env("linux", ""), "file:///c%3A/Users/u/repo", ""},
		{env("linux", "Ubuntu-22.04"), "vscode-remote://wsl%2Bubuntu-22.04/home/u/repo", "/home/u/repo"},
		{env("linux", "Ubuntu-22.04"), "vscode-remote://wsl+Ubuntu-22.04/home/u/repo", "/home/u/repo"},
		{env("linux", "Debian"), "vscode-remote://wsl%2Bubuntu-22.04/home/u/repo", ""},
		{env("windows", ""), "vscode-remote://wsl%2Bubuntu-22.04/home/u/repo", ""},
		{env("linux", "Ubuntu-22.04"), "vscode-remote://ssh-remote%2Bserver/home/u/repo", ""},
		{env("linux", ""), "file://server/share/repo", ""},
		{env("linux", ""), "not a uri", ""},
	}
	for _, c := range cases {
		if got := copilotvscode.LocalPath(c.env, c.uri); got != c.want {
			t.Errorf("%s %s: %q, want %q", c.env.GOOS, c.uri, got, c.want)
		}
	}
}

// Líneas escritas a mano. hr da [seg, nanos] de un instante.
func hr(t time.Time) string { return fmt.Sprintf("[%d,%d]", t.Unix(), t.Nanosecond()) }

var t0 = time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

type span struct {
	trace, id, parent, name string
	start, end              time.Time
	attrs                   map[string]any
	service                 string
}

func (s span) String() string {
	o := map[string]any{"traceId": s.trace, "spanId": s.id, "name": s.name,
		"startTime": json.RawMessage(hr(s.start)), "endTime": json.RawMessage(hr(s.end)),
		"attributes": s.attrs, "kind": 2, "status": map[string]any{"code": 0, "message": "SECRETO-status"}}
	if s.parent != "" {
		o["parentSpanContext"] = map[string]any{"traceId": s.trace, "spanId": s.parent}
	}
	svc := s.service
	if svc == "" {
		svc = "copilot-chat"
	}
	o["resource"] = map[string]any{"attributes": map[string]any{"service.name": svc, "service.version": "0.78.0"}}
	raw, _ := json.Marshal(o)
	return string(raw)
}

// chat es una llamada de pago con texto en los atributos que no se leen.
func chat(trace, id, parent, agent string, at time.Time, nano int) span {
	return span{trace: trace, id: id, parent: parent, name: "chat gpt-5", start: at, end: at.Add(2 * time.Second),
		attrs: map[string]any{
			"gen_ai.operation.name": "chat", "gen_ai.response.model": "gpt-5", "gen_ai.agent.name": agent,
			"gen_ai.usage.input_tokens": 1000, "gen_ai.usage.output_tokens": 50, "gen_ai.usage.cache_read.input_tokens": 400,
			"copilot_chat.copilot_usage_nano_aiu": nano, "copilot_chat.chat_session_id": "sess-1",
			"copilot_chat.request.max_prompt_tokens": 128000,
			"copilot_chat.request.options":           `{"reasoning_effort":"high","prediction":{"content":"SECRETO-codigo"}}`,
			"copilot_chat.hook_command":              "SECRETO-hook",
			"gen_ai.input.messages":                  "SECRETO-prompt",
		}}
}

func invoke(trace, id, parent string, at time.Time, attrs map[string]any) span {
	if attrs == nil {
		attrs = map[string]any{}
	}
	attrs["gen_ai.operation.name"] = "invoke_agent"
	attrs["copilot_chat.chat_session_id"] = "sess-1"
	return span{trace: trace, id: id, parent: parent, name: "invoke_agent GitHub Copilot Chat", start: at, end: at.Add(time.Minute), attrs: attrs}
}

const (
	logLine    = `{"hrTime":[1796902600,0],"body":"SECRETO-log","attributes":{"gen_ai.usage.input_tokens":1000}}`
	metricLine = `{"resource":{"_rawAttributes":[["service.name","copilot-chat"]]},"scopeMetrics":[{"metrics":[]}]}`
)

func TestTurnIsHeldUntilItsRootSpanArrives(t *testing.T) {
	s := newSetup(t, "linux", "")
	s.append(metricLine, chat("T1", "c1", "root", "panel/editAgent", t0, 100).String(), logLine,
		span{trace: "T1", id: "x1", parent: "root", name: "execute_tool read_file", start: t0, end: t0, attrs: map[string]any{}}.String())
	s.append(chat("T1", "c2", "root", "panel/editAgent", t0.Add(5*time.Second), 200).String())
	s.now = t0.Add(time.Minute)
	b, cur := s.collect(collect.Cursor{})
	if len(b.Events) != 0 || len(b.Malformed) != 0 {
		t.Fatalf("open turn emitted: %+v", b)
	}
	fc := cur.File(s.path())
	if fc.Offset != int64(len(metricLine)+1) {
		t.Fatalf("cursor offset %d should stop at the first call of the open turn", fc.Offset)
	}

	// Llega la raíz (con la rama): se emiten las dos, una sola vez.
	s.append(invoke("T1", "root", "", t0, map[string]any{"github.copilot.git.branch": "feature/x"}).String())
	b, cur = s.collect(cur)
	if len(b.Events) != 2 || initiator(b.Events[0]) != "user" || initiator(b.Events[1]) != "agent" {
		t.Fatalf("events = %d %v", len(b.Events), b.Events)
	}
	if str(b.Events[0].Context.Branch) != "feature/x" || b.Events[0].Effort == nil || b.Events[0].Effort.Value != "high" {
		t.Fatalf("context/effort: %s %v", str(b.Events[0].Context.Branch), b.Events[0].Effort)
	}
	if fc := cur.File(s.path()); fc.Offset != fc.Size {
		t.Fatalf("cursor not at end after the turn closed: %+v", fc)
	}
	b, _ = s.collect(cur)
	if len(b.Events) != 0 || b.Read != 0 {
		t.Fatalf("second pass re-read: %+v", b)
	}
}

func TestOpenTurnDoesNotReemitOtherCallsNorRecountMalformed(t *testing.T) {
	s := newSetup(t, "linux", "")
	s.append(chat("T1", "c1", "root1", "panel/editAgent", t0, 100).String(),
		chat("T2", "c2", "root2", "panel/editAgent", t0, 100).String(),
		invoke("T2", "root2", "", t0, nil).String(),
		`{"what":"SECRETO"}`,
		chat("S", "c3", "", "inline", t0, 100).String())
	s.now = t0.Add(time.Minute)
	b, cur := s.collect(collect.Cursor{})
	if len(b.Events) != 2 || b.MalformedTotal() != 1 {
		t.Fatalf("first pass: events=%d malformed=%v", len(b.Events), b.Malformed)
	}
	// T1 sigue abierta: la pasada siguiente relee desde su llamada pero no
	// vuelve a emitir T2 ni la llamada suelta ni a contar la línea mala.
	b, cur = s.collect(cur)
	if len(b.Events) != 0 || b.MalformedTotal() != 0 {
		t.Fatalf("re-read emitted or recounted: events=%d malformed=%v", len(b.Events), b.Malformed)
	}
	s.append(invoke("T1", "root1", "", t0, nil).String())
	b, _ = s.collect(cur)
	if len(b.Events) != 1 || b.Events[0].EventID != mustID(t, "T1", "c1") {
		t.Fatalf("closing T1: %+v", b.Events)
	}
}

func mustID(t *testing.T, trace, span string) string {
	t.Helper()
	id, err := event.ID("copilot_vscode", trace, span)
	must(t, err)
	return id
}

func TestStaleTurnIsEmittedWithoutItsRoot(t *testing.T) {
	s := newSetup(t, "linux", "")
	s.append(chat("T1", "c1", "root", "panel/editAgent", t0, 100).String())
	s.now = t0.Add(10 * time.Minute)
	b, cur := s.collect(collect.Cursor{})
	if len(b.Events) != 0 {
		t.Fatalf("emitted before StaleAfter")
	}
	s.now = t0.Add(time.Hour)
	b, cur = s.collect(cur)
	if len(b.Events) != 1 || initiator(b.Events[0]) != "agent" {
		t.Fatalf("stale turn: %+v", b.Events)
	}
	if fc := cur.File(s.path()); fc.Offset != fc.Size {
		t.Fatalf("cursor held after emitting a stale turn")
	}
}

func TestInitiators(t *testing.T) {
	s := newSetup(t, "linux", "")
	sub := chat("T1", "c4", "subroot", "panel/editAgent", t0.Add(4*time.Second), 100)
	sub.attrs["copilot_chat.parent_chat_session_id"] = "sess-1"
	sub.attrs["copilot_chat.chat_session_id"] = "sess-sub"
	s.append(
		chat("T1", "c0", "root", "summarizeVirtualTools", t0, 0).String(), // gratis: no cuenta
		chat("T1", "c1", "root", "retry-panel/editAgent", t0.Add(time.Second), 100).String(),
		chat("T1", "c2", "root", "panel/editAgent", t0.Add(2*time.Second), 100).String(),
		chat("T1", "c3", "root", "tool/runSubagent-explore", t0.Add(3*time.Second), 100).String(),
		sub.String(),
		invoke("T1", "subroot", "root", t0, map[string]any{"copilot_chat.parent_chat_session_id": "sess-1"}).String(),
		chat("T1", "c5", "root", "summarizeConversationHistory-full", t0.Add(5*time.Second), 100).String(),
		chat("T1", "c6", "root", "panel/editAgent", t0.Add(6*time.Second), 100).String(),
		invoke("T1", "root", "", t0, nil).String(),
		chat("S", "s1", "", "inline", t0, 100).String(), // suelta, sin turno
	)
	s.now = t0.Add(time.Minute)
	b, _ := s.collect(collect.Cursor{})
	got := map[string]string{}
	for _, e := range b.Events {
		got[e.EventID] = initiator(e)
	}
	want := map[string]string{"c1": "agent", "c2": "user", "c3": "subagent", "c4": "subagent", "c5": "compaction", "c6": "agent"}
	for span, w := range want {
		if g := got[mustID(t, "T1", span)]; g != w {
			t.Errorf("%s: initiator %s, want %s", span, g, w)
		}
	}
	if g := got[mustID(t, "S", "s1")]; g != "<nil>" {
		t.Errorf("standalone call: initiator %s, want nil", g)
	}
	for _, e := range b.Events {
		if e.EventID == mustID(t, "T1", "c4") && (e.Session.ExternalID != "sess-sub" || str(e.Session.ParentExternalID) != "sess-1") {
			t.Errorf("subagent session = %+v", e.Session)
		}
	}
	if len(b.Events) != 7 {
		t.Errorf("events = %d, want 7", len(b.Events))
	}
}

func TestDiscardedAndMalformed(t *testing.T) {
	s := newSetup(t, "linux", "")
	nes := chat("N", "n1", "", "XtabProvider", t0, 0)
	delete(nes.attrs, "copilot_chat.copilot_usage_nano_aiu")
	noNano := chat("M", "m1", "", "panel/editAgent", t0, 0)
	delete(noNano.attrs, "copilot_chat.copilot_usage_nano_aiu")
	cache := chat("M", "m2", "", "panel/editAgent", t0, 100)
	cache.attrs["gen_ai.usage.cache_read.input_tokens"] = 2000
	noUsage := chat("M", "m3", "", "panel/editAgent", t0, 100)
	delete(noUsage.attrs, "gen_ai.usage.output_tokens")
	cli := chat("C", "k1", "", "panel/editAgent", t0, 100)
	cli.service = "github-copilot"
	cliAgent := chat("C", "k2", "", "copilotcli", t0, 100)
	s.append(metricLine, logLine, nes.String(), chat("F", "f1", "", "title", t0, 0).String(), cli.String(), cliAgent.String(),
		span{trace: "O", id: "o1", name: "csdevkit.extension.activation", start: t0, end: t0, attrs: map[string]any{}}.String(),
		noNano.String(), cache.String(), noUsage.String(), `not json`, `{"foo":1}`)
	s.now = t0.Add(time.Minute)
	b, _ := s.collect(collect.Cursor{})
	want := map[string]int{"missing_nano_aiu": 1, "cache_exceeds_input": 1, "missing_usage": 1, "invalid_json": 1, "unknown_line": 1}
	if len(b.Events) != 0 || !reflect.DeepEqual(b.Malformed, want) || b.Read != 5 {
		t.Fatalf("events=%d read=%d malformed=%v", len(b.Events), b.Read, b.Malformed)
	}
}

func TestNoContentReachesEventsCursorOrFixtures(t *testing.T) {
	s := newSetup(t, "linux", "")
	s.append(chat("T", "c1", "", "panel/editAgent", t0, 100).String(), logLine, `{"bad":"SECRETO-line"}`)
	s.now = t0.Add(time.Minute)
	b, cur := s.collect(collect.Cursor{})
	raw, err := json.Marshal([]any{b, cur})
	must(t, err)
	dir := t.TempDir()
	files, err := s.c.Fixtures(context.Background(), s.env, dir)
	must(t, err)
	fx, err := os.ReadFile(files[0])
	must(t, err)
	src, err := s.c.Schema(context.Background(), s.env)
	must(t, err)
	sch, err := json.Marshal(src)
	must(t, err)
	for name, out := range map[string]string{"events": string(raw), "fixtures": string(fx), "schema": string(sch)} {
		if strings.Contains(out, "SECRETO") {
			t.Errorf("%s contains content: %s", name, out)
		}
	}
	if len(b.Events) != 1 {
		t.Fatalf("events = %d", len(b.Events))
	}
}

func TestEventIDStable(t *testing.T) {
	a := newSetup(t, "linux", "forge-distro")
	a.copyFixture("wsl")
	b1, _ := a.collect(collect.Cursor{})
	b2, _ := a.collect(collect.Cursor{})
	for i := range b1.Events {
		if b1.Events[i].EventID != b2.Events[i].EventID {
			t.Fatalf("eventId changed between runs")
		}
	}
}

func TestTruncatedOrReplacedFileIsReadFromScratch(t *testing.T) {
	s := newSetup(t, "linux", "")
	s.append(chat("A", "a1", "", "x", t0, 100).String(), chat("A", "a2", "", "x", t0, 100).String())
	s.now = t0.Add(time.Minute)
	_, cur := s.collect(collect.Cursor{})
	must(t, os.Truncate(s.path(), 0))
	s.append(chat("B", "b1", "", "x", t0, 100).String())
	b, _ := s.collect(cur)
	if len(b.Events) != 1 || b.Events[0].EventID != mustID(t, "B", "b1") {
		t.Fatalf("after truncation: %+v", b.Events)
	}
}

func TestMissingFileIsFormatError(t *testing.T) {
	s := newSetup(t, "linux", "")
	_, _, err := s.c.Collect(context.Background(), s.env, collect.Cursor{}, fixtureDay)
	if !errors.Is(err, collect.ErrFormat) {
		t.Fatalf("err = %v", err)
	}
	if s.c.Detect(s.env).Installed {
		t.Fatalf("installed without the file")
	}
}

func TestActivity(t *testing.T) {
	s := newSetup(t, "linux", "")
	nes := chat("N", "n1", "", "XtabProvider", t0, 0)
	s.append(metricLine, logLine, nes.String())
	if s.c.Activity(s.env, t0.Add(-time.Hour)) {
		t.Fatalf("metrics, logs and NES count as activity")
	}
	s.append(chat("T", "c1", "root", "panel/editAgent", t0, 0).String())
	if !s.c.Activity(s.env, t0.Add(-time.Hour)) {
		t.Fatalf("a new chat span is activity")
	}
	if s.c.Activity(s.env, t0.Add(time.Hour)) {
		t.Fatalf("spans before since count as activity")
	}
}

func TestDetectVersion(t *testing.T) {
	s := newSetup(t, "linux", "")
	dir := t.TempDir()
	var files []string
	for i, v := range []string{"0.77.1", "0.78.0", "bad"} {
		p := filepath.Join(dir, fmt.Sprint(i, ".json"))
		must(t, os.WriteFile(p, []byte(`{"name":"copilot-chat","version":"`+v+`"}`), 0o644))
		files = append(files, p)
	}
	s.c.VersionFiles = func(collect.Env) []string { return files }
	s.append(metricLine)
	if d := s.c.Detect(s.env); !d.Installed || d.Version != "0.78.0" {
		t.Fatalf("detect = %+v", d)
	}
}

// Truncado (D65, D104).

func (s *setup) consumed(size int64) collect.Cursor {
	s.t.Helper()
	s.c.TruncateSize = size
	s.c.TruncateIdle = time.Minute
	_, cur := s.collect(collect.Cursor{})
	return cur
}

func TestTruncateConditions(t *testing.T) {
	s := newSetup(t, "linux", "")
	s.append(chat("A", "a1", "", "x", t0, 100).String())
	must(t, os.Chtimes(s.path(), t0, t0))
	s.now = t0.Add(10 * time.Minute)
	size := func() int64 {
		info, err := os.Stat(s.path())
		must(t, err)
		return info.Size()
	}

	// Por debajo del tamaño mínimo: no.
	cur := s.consumed(1 << 30)
	if _, changed, err := s.c.AfterCommit(context.Background(), s.env, cur); changed || err != nil {
		t.Fatalf("truncated below the size threshold")
	}
	// Escrito hace poco: no.
	cur = s.consumed(1)
	s.now = t0.Add(30 * time.Second)
	if _, changed, _ := s.c.AfterCommit(context.Background(), s.env, cur); changed {
		t.Fatalf("truncated a file written recently")
	}
	s.now = t0.Add(10 * time.Minute)
	// Crecido desde la lectura: no.
	s.append(chat("A", "a2", "", "x", t0, 100).String())
	must(t, os.Chtimes(s.path(), t0, t0))
	if _, changed, _ := s.c.AfterCommit(context.Background(), s.env, cur); changed || size() == 0 {
		t.Fatalf("truncated a file that grew after the read")
	}
	// Con un turno abierto (cursor retenido): no.
	s.append(chat("B", "b1", "root", "x", t0.Add(9*time.Minute), 100).String())
	must(t, os.Chtimes(s.path(), t0, t0))
	cur = s.consumed(1)
	if _, changed, _ := s.c.AfterCommit(context.Background(), s.env, cur); changed || size() == 0 {
		t.Fatalf("truncated with an open turn")
	}
	// Consumido entero, grande e inactivo: sí, y el cursor vuelve a 0.
	s.append(invoke("B", "root", "", t0, nil).String())
	must(t, os.Chtimes(s.path(), t0, t0))
	cur = s.consumed(1)
	next, changed, err := s.c.AfterCommit(context.Background(), s.env, cur)
	if err != nil || !changed || size() != 0 {
		t.Fatalf("not truncated: changed=%v err=%v size=%d", changed, err, size())
	}
	if fc := next.File(s.path()); fc.Offset != 0 || fc.ID != cur.File(s.path()).ID {
		t.Fatalf("cursor after truncation = %+v", fc)
	}
	// VS Code sigue escribiendo al principio: se lee desde 0.
	s.append(chat("C", "c1", "", "x", t0, 100).String())
	b, _ := s.collect(next)
	if len(b.Events) != 1 || b.Events[0].EventID != mustID(t, "C", "c1") {
		t.Fatalf("after truncation: %+v", b.Events)
	}
}

// Un escritor como VS Code (fichero abierto en append todo el tiempo) añade
// llamadas entre pasadas, a medias durante una lectura y después de truncar:
// ninguna se pierde ni se cuenta dos veces. Orden fijo, sin tiempos reales.
func TestAppendingWriterAcrossReadsAndTruncationLosesNothing(t *testing.T) {
	s := newSetup(t, "linux", "")
	s.c.TruncateSize = 1
	s.c.TruncateIdle = time.Minute
	s.append(metricLine)
	w, err := os.OpenFile(s.path(), os.O_APPEND|os.O_WRONLY, 0o644)
	must(t, err)
	defer func() { _ = w.Close() }()
	write := func(text string) {
		t.Helper()
		_, err := w.WriteString(text)
		must(t, err)
	}
	line := func(i int) string { return chat("W", fmt.Sprint("w", i), "", "x", t0, 100).String() + "\n" }
	seen := map[string]int{}
	cur := collect.Cursor{}
	pass := func() {
		t.Helper()
		b, next := s.collect(cur)
		for _, e := range b.Events {
			seen[e.EventID]++
		}
		cur = next
	}
	// Inactivo desde t0 y ya leído entero: se puede truncar.
	idle := func() { must(t, os.Chtimes(s.path(), t0, t0)); s.now = t0.Add(10 * time.Minute) }
	truncate := func() bool {
		t.Helper()
		next, changed, err := s.c.AfterCommit(context.Background(), s.env, cur)
		must(t, err)
		if changed {
			cur = next
		}
		return changed
	}

	write(line(0) + line(1))
	pass()
	// Una línea a medio escribir no se lee hasta que llega su salto de línea.
	half := line(2)
	write(half[:len(half)/2])
	pass()
	write(half[len(half)/2:])
	// Crecido desde la lectura: no se trunca aunque lleve tiempo inactivo.
	idle()
	if truncate() {
		t.Fatalf("truncated a file that grew after the read")
	}
	pass()
	idle()
	if !truncate() {
		t.Fatalf("not truncated after reading everything")
	}
	// VS Code sigue en append: escribe desde el principio y se lee una vez.
	write(line(3))
	pass()
	write(line(4))
	pass()
	idle()
	if !truncate() {
		t.Fatalf("not truncated the second time")
	}
	write(line(5))
	pass()
	for i := range 6 {
		if n := seen[mustID(t, "W", fmt.Sprint("w", i))]; n != 1 {
			t.Fatalf("call w%d seen %d times", i, n)
		}
	}
}

// La carrera aceptada (D187): una línea escrita justo entre la comprobación
// y el truncado se pierde; la siguiente se lee con normalidad.
func TestWriteBetweenStatAndTruncateIsLost(t *testing.T) {
	s := newSetup(t, "linux", "")
	s.append(chat("A", "a1", "", "x", t0, 100).String())
	must(t, os.Chtimes(s.path(), t0, t0))
	s.now = t0.Add(10 * time.Minute)
	cur := s.consumed(1)
	s.c.BeforeTruncate = func() { s.append(chat("A", "lost", "", "x", t0, 100).String()) }
	next, changed, err := s.c.AfterCommit(context.Background(), s.env, cur)
	if err != nil || !changed {
		t.Fatalf("not truncated: changed=%v err=%v", changed, err)
	}
	s.c.BeforeTruncate = nil
	s.append(chat("A", "a2", "", "x", t0, 100).String())
	b, _ := s.collect(next)
	if len(b.Events) != 1 || b.Events[0].EventID != mustID(t, "A", "a2") {
		t.Fatalf("after truncation: %+v", b.Events)
	}
}
