package claudecode

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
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
	"github.com/hiberus-industria/forge/cli/internal/translate"
)

// Sesión escrita a mano con la estructura de 2.1.336 (testdata/…/vw-picking).
const (
	anaProject = "-home-ana-dev-vw-picking"
	anaSession = "5e55-ana-0001"
)

// fakeGit resuelve cualquier ruta al repo de la sesión de Ana.
type fakeGit struct{}

func (fakeGit) Resolve(_ context.Context, path string) (gitctx.Context, error) {
	p, kind := gitctx.NormalizePath(path, "/home/ana")
	return gitctx.Context{Repo: "github.com/hiberus-i50/vw-picking", Path: p, PathKind: kind}, nil
}

// copyTestdata copia los fixtures a una carpeta temporal que hace de
// CLAUDE_CONFIG_DIR (los tests modifican ficheros).
func copyTestdata(t *testing.T) string {
	t.Helper()
	dst := t.TempDir()
	err := filepath.Walk(filepath.Join("testdata", "claude"), func(p string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(filepath.Join("testdata", "claude"), p)
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		raw, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		return os.WriteFile(target, raw, 0o644)
	})
	if err != nil {
		t.Fatal(err)
	}
	return dst
}

func envFor(dir string) collect.Env {
	return collect.Env{
		UserHome: "/home/ana",
		Getenv: func(k string) string {
			if k == ConfigDirEnv {
				return dir
			}
			return ""
		},
		Git: fakeGit{},
	}
}

func collectAll(t *testing.T, dir string, cur collect.Cursor) (collect.Batch, collect.Cursor) {
	t.Helper()
	b, next, err := New().Collect(context.Background(), envFor(dir), cur, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	return b, next
}

func byID(t *testing.T, b collect.Batch) map[string]event.UsageEvent {
	t.Helper()
	out := map[string]event.UsageEvent{}
	for _, e := range b.Events {
		if _, dup := out[e.EventID]; dup {
			t.Errorf("duplicated eventId %s", e.EventID)
		}
		out[e.EventID] = e
	}
	return out
}

func mustID(t *testing.T, parts ...string) string {
	t.Helper()
	id, err := event.ID(append([]string{Kind}, parts...)...)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func initiator(e event.UsageEvent) string {
	if e.Initiator == nil {
		return "<nil>"
	}
	return e.Initiator.Value.(string)
}

func TestInteractiveSession(t *testing.T) {
	dir := copyTestdata(t)
	b, _ := collectAll(t, dir, collect.Cursor{})
	ev := byID(t, b)

	cases := []struct {
		msg, initiator, provider, speed string
	}{
		{"msg_A", "user", "anthropic", "standard"},
		{"msg_B", "agent", "anthropic", "fast"},         // tras un tool_result
		{"msg_C", "agent", "anthropic", "standard"},     // peer no es turno
		{"msg_D", "agent", "anthropic", "standard"},     // task-notification no es turno
		{"msg_E", "agent", "anthropic", "standard"},     // coordinator no es turno
		{"msg_E2", "agent", "anthropic", "standard"},    // el resumen de compactación no es turno
		{"msg_F", "user", "github-copilot", "standard"}, // sdk-ts sin requestId (D60); <synthetic> no gasta el turno
		{"msg_G", "agent", "anthropic", "standard"},     // sdk-ts con requestId
		{"msg_S1", "subagent", "anthropic", "standard"},
	}
	for _, c := range cases {
		e, ok := ev[mustID(t, c.msg)]
		if !ok {
			t.Errorf("%s: no event", c.msg)
			continue
		}
		if got := initiator(e); got != c.initiator {
			t.Errorf("%s: initiator %s, want %s", c.msg, got, c.initiator)
		}
		if e.Provider.Raw != c.provider || string(e.Speed) != c.speed {
			t.Errorf("%s: provider %s speed %s", c.msg, e.Provider.Raw, e.Speed)
		}
		if e.Session.ExternalID != anaSession || e.Session.ParentExternalID != nil {
			t.Errorf("%s: session %+v", c.msg, e.Session)
		}
	}

	a := ev[mustID(t, "msg_A")]
	want := event.Tokens{Input: 12, Output: 630, Reasoning: 200, CacheRead: 54000, CacheWrite5M: 100, CacheWrite1H: 2100}
	if a.Tokens != want {
		t.Errorf("msg_A tokens %+v, want %+v", a.Tokens, want)
	}
	if a.Effort == nil || a.Effort.Value != "high" || ev[mustID(t, "msg_E")].Effort != nil {
		t.Errorf("effort: msg_A %v, msg_E (xhigh) %v", a.Effort, ev[mustID(t, "msg_E")].Effort)
	}
	if a.Model.Raw != "claude-sonnet-5-5" || *a.Tool.Version != "2.1.336" || a.ParserRev != ParserRev ||
		a.ContextLimit != nil || a.DurationMs != nil || a.Reported.CostUSD != nil || a.Estimated {
		t.Errorf("msg_A fields %+v", a)
	}
	if *a.Context.Path != "~/dev/vw-picking" || *a.Context.Repo != "github.com/hiberus-i50/vw-picking" ||
		*a.Context.Branch != "56-cambiar-color-boton" || a.Context.PathKind.Value != "posix" {
		t.Errorf("msg_A context %+v", a.Context)
	}
	if !a.OccurredAt.Equal(time.Date(2026, 12, 8, 9, 0, 5, 0, time.UTC)) {
		t.Errorf("msg_A occurredAt %s", a.OccurredAt)
	}

	// Compactación desde model-calls (D107) con su coste; la abortada sin
	// tokens se descarta.
	cmp, ok := ev[mustID(t, "model_call", "req_compact1")]
	if !ok || initiator(cmp) != "compaction" || cmp.Model.Raw != "claude-sonnet-5-5" ||
		cmp.Tokens != (event.Tokens{Input: 3650, Output: 550, CacheRead: 25302, CacheWrite5M: 76}) ||
		cmp.Session.ExternalID != anaSession || cmp.Effort != nil {
		t.Errorf("compaction %+v", cmp)
	}
	if _, ok := ev[mustID(t, "model_call", "req_compact2")]; ok {
		t.Error("aborted call without tokens emitted")
	}
	// msg_H no acaba en \n: no se procesa.
	if _, ok := ev[mustID(t, "msg_H")]; ok {
		t.Error("unterminated last line processed")
	}
	if b.Malformed[malformedMessageID] != 1 || b.Malformed[malformedReasoning] != 1 {
		t.Errorf("malformed %v", b.Malformed)
	}
}

func TestProbeSessions(t *testing.T) {
	b, _ := collectAll(t, copyTestdata(t), collect.Cursor{})
	var headless, compaction int
	for _, e := range b.Events {
		if e.Session.ExternalID == anaSession {
			continue
		}
		if *e.Tool.Version != "2.1.341" || e.Provider.Raw != "anthropic" || e.Model.Raw != "claude-haiku-5-5" {
			t.Errorf("probe event %+v", e)
		}
		switch initiator(e) {
		case "<nil>":
			headless++ // modo -p: las líneas user no traen origin (D107)
		case "compaction":
			compaction++
			if e.Tokens != (event.Tokens{Input: 3650, Output: 550, CacheRead: 25302, CacheWrite5M: 76}) {
				t.Errorf("probe compaction tokens %+v", e.Tokens)
			}
		default:
			t.Errorf("probe initiator %s", initiator(e))
		}
	}
	if headless == 0 || compaction != 1 {
		t.Errorf("headless %d, compaction %d", headless, compaction)
	}
	// Un evento conocido de la sonda de turnos: tokens exactos.
	e, ok := byID(t, b)[mustID(t, "anon-0ef67a44b1c12a5f")]
	if !ok || e.Tokens != (event.Tokens{Input: 2, Output: 74, CacheRead: 11980, CacheWrite1H: 13302}) {
		t.Errorf("probe turn %+v", e)
	}
}

func TestEveryEventPassesTheContractAndSanityChecks(t *testing.T) {
	b, _ := collectAll(t, copyTestdata(t), collect.Cursor{})
	if len(b.Events) == 0 {
		t.Fatal("no events")
	}
	for _, e := range b.Events {
		e.DeviceID = "0193f2a1-0000-7000-8000-000000000000"
		if reason := translate.Check(&e, time.Date(2026, 12, 11, 0, 0, 0, 0, time.UTC), time.Hour); reason != "" {
			t.Errorf("%s: %s", e.EventID, reason)
		}
	}
}

func TestEventIDsAreStableAndOnePerResponse(t *testing.T) {
	dir := copyTestdata(t)
	b1, _ := collectAll(t, dir, collect.Cursor{})
	b2, _ := collectAll(t, dir, collect.Cursor{})
	ids := func(b collect.Batch) []string {
		out := make([]string, len(b.Events))
		for i, e := range b.Events {
			out[i] = e.EventID
		}
		return out
	}
	if !reflect.DeepEqual(ids(b1), ids(b2)) {
		t.Error("eventIds differ between runs")
	}
	// Vector fijo: hash(claude_code, message.id), sin sessionId ni requestId.
	if got := mustID(t, "msg_A"); got != "sha256:"+sha("claude_code\x1fmsg_A") {
		t.Errorf("eventId formula changed: %s", got)
	}
	// msg_B está en el principal y en el subagente: un solo evento, con el
	// initiator del principal (se lee antes).
	n := 0
	for _, e := range b1.Events {
		if e.EventID == mustID(t, "msg_B") {
			n++
		}
	}
	if n != 1 {
		t.Errorf("msg_B emitted %d times", n)
	}
}

func TestInitiatorSurvivesPassesAndCursorSkipsReadLines(t *testing.T) {
	dir := copyTestdata(t)
	_, cur := collectAll(t, dir, collect.Cursor{})
	main := filepath.Join(dir, "projects", anaProject, anaSession+".jsonl")
	// La línea a medias de msg_H termina en la pasada siguiente: es la
	// respuesta al último mensaje de la persona, leído en la pasada anterior.
	f, err := os.OpenFile(main, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.WriteString("\n")
	_ = f.Close()
	b, next := collectAll(t, dir, cur)
	if len(b.Events) != 1 || b.Events[0].EventID != mustID(t, "msg_H") || initiator(b.Events[0]) != "user" {
		t.Fatalf("second pass %+v", b.Events)
	}
	if b3, _ := collectAll(t, dir, next); len(b3.Events) != 0 || b3.Read != 0 {
		t.Errorf("third pass read again: %d events", len(b3.Events))
	}
}

func TestRereadsTruncatedFile(t *testing.T) {
	dir := copyTestdata(t)
	_, cur := collectAll(t, dir, collect.Cursor{})
	main := filepath.Join(dir, "projects", anaProject, anaSession+".jsonl")
	raw, _ := os.ReadFile(main)
	first := strings.SplitAfterN(string(raw), "\n", 6) // hasta msg_A
	if err := os.WriteFile(main, []byte(strings.Join(first[:5], "")), 0o644); err != nil {
		t.Fatal(err)
	}
	b, _ := collectAll(t, dir, cur)
	if len(b.Events) != 1 || initiator(b.Events[0]) != "user" {
		t.Errorf("reread %+v", b.Events)
	}
}

func TestSinceSkipsOlderLines(t *testing.T) {
	dir := copyTestdata(t)
	since := time.Date(2026, 12, 8, 9, 0, 19, 0, time.UTC)
	b, _, err := New().Collect(context.Background(), envFor(dir), collect.Cursor{}, since)
	if err != nil {
		t.Fatal(err)
	}
	ev := byID(t, b)
	// msg_F sigue siendo user: el mensaje de la persona, anterior a since,
	// también cuenta para el initiator.
	if e, ok := ev[mustID(t, "msg_F")]; !ok || initiator(e) != "user" {
		t.Errorf("msg_F %+v", e)
	}
	if _, ok := ev[mustID(t, "msg_A")]; ok {
		t.Error("msg_A is older than since")
	}
}

func TestMissingProjectsIsFormatError(t *testing.T) {
	dir := t.TempDir()
	if det := New().Detect(envFor(dir)); det.Installed {
		t.Error("detected without projects")
	}
	_, _, err := New().Collect(context.Background(), envFor(dir), collect.Cursor{}, time.Time{})
	if !errorsIs(err, collect.ErrFormat) {
		t.Errorf("err %v", err)
	}
}

func TestDetectAndActivity(t *testing.T) {
	dir := copyTestdata(t)
	old := time.Now().Add(-48 * time.Hour)
	_ = filepath.Walk(dir, func(p string, _ os.FileInfo, _ error) error { return os.Chtimes(p, old, old) })
	c := New()
	if c.Activity(envFor(dir), time.Now().Add(-time.Hour)) {
		t.Error("activity without changes")
	}
	main := filepath.Join(dir, "projects", anaProject, anaSession+".jsonl")
	now := time.Now()
	_ = os.Chtimes(main, now, now)
	det := c.Detect(envFor(dir))
	if !det.Installed || det.Version != "2.1.336" {
		t.Errorf("detect %+v", det)
	}
	if !c.Activity(envFor(dir), time.Now().Add(-time.Hour)) {
		t.Error("no activity after a transcript grew")
	}
	if c.Tested().Classify(det.Version) != collect.VersionTested || c.Tested().Classify("2.1.341") != collect.VersionTested {
		t.Error("fixture versions outside Tested()")
	}
}

// secrets son textos de los fixtures que no pueden llegar a ninguna salida.
var secrets = []string{"SECRETO", "/home/ana", "refactoriza", "respuesta privada"}

func TestNoContentReachesEventsCursorSchemaOrFixtures(t *testing.T) {
	dir := copyTestdata(t)
	b, cur := collectAll(t, dir, collect.Cursor{})
	evs, _ := json.Marshal(b)
	curs, _ := json.Marshal(cur.Files[filepath.Join(dir, "projects", anaProject, anaSession+".jsonl")])
	sources, err := New().Schema(context.Background(), envFor(dir))
	if err != nil {
		t.Fatal(err)
	}
	sch, _ := json.Marshal(sources)
	fdir := t.TempDir()
	files, err := New().Fixtures(context.Background(), envFor(dir), fdir)
	if err != nil || len(files) == 0 {
		t.Fatalf("fixtures %v %v", files, err)
	}
	var fx strings.Builder
	for _, f := range files {
		raw, _ := os.ReadFile(f)
		fx.Write(raw)
		fx.WriteString(f)
	}
	for name, out := range map[string]string{"events": string(evs), "cursor": string(curs), "schema": string(sch), "fixtures": fx.String()} {
		for _, s := range secrets {
			if strings.Contains(out, s) {
				t.Errorf("%s leaks %q", name, s)
			}
		}
	}
	if !strings.Contains(string(sch), "api-request") {
		t.Errorf("schema lacks line types: %s", sch)
	}

	// Los fixtures extraídos siguen sirviendo al parser.
	fb, _, err := New().Collect(context.Background(), envFor(fdir), collect.Cursor{}, time.Time{})
	if err != nil || len(fb.Events) != len(b.Events) {
		t.Errorf("fixtures give %d events (err %v), want %d", len(fb.Events), err, len(b.Events))
	}
}

// contentKeys son claves de las fuentes que llevan texto (04 § Claude Code).
var contentKeys = map[string]bool{
	"content": true, "text": true, "thinking": true, "turns": true, "stdout": true,
	"stderr": true, "toolUseResult": true, "input": true, "lastPrompt": true, "aiTitle": true,
	"summary": true, "request": true, "messages": true, "system": true,
}

func TestParserStructsHaveNoContentFields(t *testing.T) {
	seen := map[reflect.Type]bool{}
	var walk func(reflect.Type, string)
	walk = func(tp reflect.Type, path string) {
		for tp.Kind() == reflect.Pointer || tp.Kind() == reflect.Slice || tp.Kind() == reflect.Map {
			tp = tp.Elem()
		}
		if tp.Kind() != reflect.Struct || seen[tp] {
			return
		}
		seen[tp] = true
		for i := range tp.NumField() {
			f := tp.Field(i)
			tag := strings.Split(f.Tag.Get("json"), ",")[0]
			if contentKeys[tag] {
				t.Errorf("%s.%s reads content key %q", path, f.Name, tag)
			}
			if f.Type.Kind() == reflect.Interface {
				t.Errorf("%s.%s is an interface: could hold anything", path, f.Name)
			}
			walk(f.Type, path+"."+tag)
		}
	}
	walk(reflect.TypeOf(line{}), "line")
}

func TestSchemaWriteHasStructureOnly(t *testing.T) {
	dir := copyTestdata(t)
	sources, err := New().Schema(context.Background(), envFor(dir))
	if err != nil {
		t.Fatal(err)
	}
	path, err := schema.Write(t.TempDir(), schema.Report{Tool: Kind, GeneratedAt: reportTime, Sources: sources})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(path)
	if strings.Contains(string(raw), "msg_A") || strings.Contains(string(raw), "5e55-ana") {
		t.Error("schema leaks ids")
	}
}

func sha(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func errorsIs(err, target error) bool { return errors.Is(err, target) }

// reportTime es la fecha fija de los informes de esquema de los tests: con
// time.Now() la búsqueda de valores fallaba si la hora contenía sus dígitos.
var reportTime = time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
