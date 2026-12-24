package translate

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/channels"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/journal"
)

func ids(events []event.UsageEvent) []string {
	out := make([]string, len(events))
	for i, e := range events {
		out[i] = e.EventID
	}
	slices.Sort(out)
	return out
}

func TestRepeatingDoesNotDuplicate(t *testing.T) {
	h := newHarness(t)
	h.filter = channels.NewFilter([]api.Channel{{ToolKind: "claude_code", Provider: "otro"}})
	lines := fixture(t, claudeKind, "subagent")
	h.replay(lines)
	first := h.pass(claudeCode)[0]
	discarded := func() int { return one[int](h, "SELECT COALESCE(SUM(count), 0) FROM discarded_channels") }
	if first.Discarded["anthropic"] != 5 || discarded() != 5 || len(h.send()) != 0 {
		t.Fatalf("report = %+v", first)
	}
	// Nada nuevo.
	if r := h.pass(claudeCode)[0]; r.Calls != 0 || discarded() != 5 {
		t.Fatalf("second pass = %+v", r)
	}
	// El canal se mapea: una relectura los recupera, con el mismo contexto y sin volver a
	// sumar los descartados.
	h.resync(claudeKind, noon.AddDate(0, 0, -1))
	if r := h.pass(claudeCode)[0]; r.Queued != 0 || discarded() != 5 {
		t.Fatalf("reread of a discarded channel = %+v, %d discarded", r, discarded())
	}
	h.filter = everything
	h.resync(claudeKind, noon.AddDate(0, 0, -1))
	if r := h.pass(claudeCode)[0]; r.Queued != 5 || r.Calls != 0 {
		t.Fatalf("reread = %+v", r)
	}
	recovered := h.send()
	h.resync(claudeKind, noon.AddDate(0, 0, -1))
	h.pass(claudeCode)
	if again := h.send(); !reflect.DeepEqual(again, recovered) || len(again) != 5 {
		t.Fatalf("another reread changes the events:\n%+v\n%+v", again, recovered)
	}
	if n := len(h.notes()); n != 5 {
		t.Errorf("%d notes for 5 uses", n)
	}
	if n := one[int](h, "SELECT COUNT(*) FROM resync_requests") + one[int](h, "SELECT COUNT(*) FROM cursors WHERE source LIKE '%reread'"); n != 0 {
		t.Errorf("%d rereads left", n)
	}
	// La misma señal, enviada dos veces: junta y en pasadas distintas.
	h.receive(claudeCall("s", "r", h.now, nil), claudeCall("s", "r", h.now, nil), claudeFolder("SessionStart", "s", "", "/home/ana/a", h.now))
	if r := h.pass(claudeCode)[0]; r.Queued != 1 {
		t.Fatalf("sent twice = %+v", r)
	}
	h.receive(claudeCall("s", "r", h.now, nil))
	if h.pass(claudeCode); len(h.send()) != 1 {
		t.Fatal("a repeated signal is another use")
	}
	// En una pasada tampoco se descarta dos veces, ni en el mismo lote ni en otro.
	h.filter = channels.NewFilter(nil)
	for _, batch := range []int{batchCalls, 1} {
		h.runner.calls = batch
		id := "batch of " + itoa(batch)
		h.receive(claudeCall("s", id, h.now, nil), claudeCall("s", id, h.now, nil))
		if r := h.pass(claudeCode)[0]; r.Discarded["anthropic"] != 1 {
			t.Errorf("%s: %d discarded", id, r.Discarded["anthropic"])
		}
	}
}

// git ejecuta git en dir, sin la configuración de quien lanza los tests.
func git(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-c", "user.name=ana", "-c", "user.email=ana@example.com", "-c", "commit.gpgsign=false"}, args...)...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

// worktree crea un repo con un worktree en otra rama y devuelve su carpeta.
func worktree(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	repo, wt := filepath.Join(root, "proyecto"), filepath.Join(root, "wt")
	must(t, os.Mkdir(repo, 0o755))
	git(t, repo, "init", "-q", "-b", "main")
	git(t, repo, "remote", "add", "origin", "https://github.com/acme/proyecto.git")
	git(t, repo, "commit", "-q", "--allow-empty", "-m", "x")
	git(t, repo, "worktree", "add", "-q", "-b", "56-cambio", wt)
	return wt
}

// Con la tabla corregida, un uso cambia sus medidas y nada de lo que el servidor no
// admite cambiar (D114), aunque su worktree ya no exista.
func TestNewTableKeepsTheContext(t *testing.T) {
	wt := worktree(t)
	h := newHarness(t)
	h.now = time.Now().UTC()
	h.receive(
		claudeFolder("SessionStart", "s", "", filepath.Dir(wt), h.now), claudeFolder("SubagentStart", "s", "a", wt, h.now),
		claudeCall("s", "r", h.now.Add(time.Second), map[string]any{"agent_id": "a"}),
	)
	h.now = h.now.Add(2 * time.Second)
	h.pass(claudeCode)
	before := h.send()[0]
	if value(before.Context.Repo) != "github.com/acme/proyecto" || value(before.Context.Branch) != "56-cambio" {
		t.Fatalf("context = %s %s", value(before.Context.Repo), value(before.Context.Branch))
	}
	must(t, os.RemoveAll(filepath.Dir(wt)))

	fixed := claudeCode
	fixed.Rev = 2
	fixed.New = func() Translator { return &otherTokens{} }
	h.restart() // sin la caché de git
	h.resync(claudeKind, h.now.AddDate(0, 0, -1))
	h.pass(fixed)
	after := h.send()[0]
	if after.ParserRev != 2 || after.Tokens.Input != before.Tokens.Input+1 {
		t.Fatalf("after = %+v", after)
	}
	if after.EventID != before.EventID || !after.OccurredAt.Equal(before.OccurredAt) || !reflect.DeepEqual(after.Context, before.Context) ||
		!reflect.DeepEqual(after.Session, before.Session) || after.Tool.Kind != before.Tool.Kind || after.Provider != before.Provider {
		t.Fatalf("immutable data changed:\n%+v\n%+v", before, after)
	}
	// Un segundo cambio de tabla sigue encontrando el primer contexto.
	fixed.Rev = 3
	h.resync(claudeKind, h.now.AddDate(0, 0, -1))
	h.pass(fixed)
	if again := h.send()[0]; again.ParserRev != 3 || !reflect.DeepEqual(again.Context, before.Context) {
		t.Fatalf("again = %+v", again)
	}
}

// otherTokens es la tabla de Claude Code, que lee otra entrada.
type otherTokens struct{ claudeTranslator }

func (o *otherTokens) Call(l journal.Line) (*Call, string) {
	c, reason := o.claudeTranslator.Call(l)
	if c != nil {
		c.Event.Tokens.Input++
	}
	return c, reason
}

// Un corte entre el apunte en el diario y la base de datos no pierde el uso ni cambia el
// contexto con el que se apuntó: el servidor no admitiría otro.
func TestCutBetweenTheNoteAndTheDatabase(t *testing.T) {
	for _, name := range []string{"at once", "after waiting"} {
		t.Run(name, func(t *testing.T) {
			wt := worktree(t)
			h := newHarness(t)
			h.now = time.Now().UTC().Add(time.Second)
			call, folder := claudeCall("s", "r", h.now, nil), claudeFolder("SessionStart", "s", "", wt, h.now)
			h.receive(call)
			if name == "after waiting" {
				h.pass(claudeCode)
			}
			h.receive(folder)
			h.exec("CREATE TRIGGER cut BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'cut'); END")
			for range 2 { // también dos veces
				if _, err := h.runner.Pass(context.Background(), claudeCode, h.filter, true); err == nil {
					t.Fatal("the pass did not fail")
				}
				h.restart()
				must(t, os.RemoveAll(wt))
			}
			if n := one[int](h, "SELECT COUNT(*) FROM outbox"); n != 0 {
				t.Fatalf("%d uses queued", n)
			}
			h.exec("DROP TRIGGER cut")
			h.pass(claudeCode)
			uses := h.send()
			if len(uses) != 1 || value(uses[0].Context.Branch) != "56-cambio" {
				t.Fatalf("uses = %+v", uses)
			}
			if n := one[int](h, "SELECT COUNT(*) FROM waiting_calls"); n != 0 || len(h.notes()) != 1 {
				t.Fatalf("%d waiting, %d notes", n, len(h.notes()))
			}
		})
	}
}

func TestWaitsForTheFolder(t *testing.T) {
	h := newHarness(t)
	h.receive(claudeCall("s", "r", h.now, nil))
	seen := h.now
	r := h.pass(claudeCode)[0]
	if r.Waiting != 1 || r.Queued != 0 || !r.LastCall.Equal(seen) || r.Calls != 1 {
		t.Fatalf("report = %+v", r)
	}
	// Un aviso de otra sesión no es el suyo. Y volver a leerla no reinicia la espera.
	h.now = seen.Add(20 * time.Hour)
	h.receive(claudeFolder("SessionStart", "otra", "", "/home/ana/b", h.now))
	h.resync(claudeKind, seen.AddDate(0, 0, -1))
	if r = h.pass(claudeCode)[0]; r.Waiting != 1 {
		t.Fatalf("report = %+v", r)
	}
	if got := one[string](h, "SELECT seen_at || ' ' || again_at FROM waiting_calls"); got != stamp(seen)+" "+stamp(seen.Add(maxWait)) {
		t.Fatalf("waits since and until %s", got)
	}
	// Un minuto antes de las 24 h llega el suyo.
	h.now = seen.Add(maxWait - time.Minute)
	h.receive(claudeFolder("CwdChanged", "s", "", "/home/ana/a", h.now))
	if r = h.pass(claudeCode)[0]; r.Waiting != 0 || r.Queued != 1 || r.Calls != 0 {
		t.Fatalf("report = %+v", r)
	}
	if e := h.send()[0]; value(e.Context.Path) != "~/a" || e.Context.PathKind.Value != "posix" {
		t.Fatalf("context = %+v", e.Context)
	}

	// Sin aviso, a las 24 h de leerla, no de hacerla, sale sin carpeta.
	h.receive(claudeCall("s2", "r", h.now.Add(-48*time.Hour), nil))
	h.pass(claudeCode)
	h.now = h.now.Add(maxWait - time.Second)
	if h.pass(claudeCode); len(h.send()) != 0 {
		t.Fatal("it left early")
	}
	h.now = h.now.Add(time.Second)
	h.pass(claudeCode)
	uses := h.send()
	if len(uses) != 1 || uses[0].Context != (event.Context{}) {
		t.Fatalf("uses = %+v", uses)
	}
	// Y así se queda, aunque el aviso llegue después.
	h.receive(claudeFolder("SessionStart", "s2", "", "/home/ana/c", h.now))
	h.resync(claudeKind, noon.AddDate(0, 0, -5))
	h.pass(claudeCode)
	for _, e := range h.send() {
		if e.EventID == uses[0].EventID && e.Context != (event.Context{}) {
			t.Fatalf("context = %+v", e.Context)
		}
	}
}

// Una tabla que deja de reconocer una llamada, o le da otra clave, no la deja
// esperando para siempre.
func TestWaitingCallsFollowTheTable(t *testing.T) {
	h := newHarness(t)
	h.receive(claudeCall("s", "r", h.now, nil))
	h.pass(claudeCode)
	changed := claudeCode
	changed.New = func() Translator { return &otherKey{} }
	h.receive(claudeFolder("SessionStart", "s", "", "/home/ana/a", h.now))
	h.pass(changed)
	if uses := h.send(); len(uses) != 1 || one[int](h, "SELECT COUNT(*) FROM waiting_calls") != 0 {
		t.Fatalf("uses = %+v", uses)
	}
	// Con otra clave, y aún sin su carpeta: en Codex, cualquier span de la conversación la
	// despierta.
	h.receive(codexCall("c", h.now, nil))
	h.pass(codex)
	seen := one[string](h, "SELECT seen_at FROM waiting_calls")
	changed = codex
	changed.New = func() Translator { return &otherCodexKey{} }
	h.now = h.now.Add(time.Minute)
	span := func(turn string, start, end time.Time) []journal.Line {
		return []journal.Line{codexSpan("run_sampling_request", "", turn, "/home/ana/a", start, end), codexSpan("codex.sampling", "c", turn, "", start, end)}
	}
	h.receive(span("before", noon.Add(-time.Minute), noon.Add(-time.Second))...)
	if r := h.pass(changed)[0]; r.Waiting != 1 || r.Queued != 0 || r.Calls != 0 || one[string](h, "SELECT seen_at FROM waiting_calls") != seen {
		t.Fatalf("report = %+v", r)
	}
	h.receive(span("its", noon, noon.Add(time.Minute))...)
	if r := h.pass(changed)[0]; r.Waiting != 0 || len(h.send()) != 1 {
		t.Fatalf("report = %+v", r)
	}
	h.receive(claudeCall("s2", "r", h.now, nil))
	h.pass(claudeCode)
	h.exec("UPDATE waiting_calls SET line = json_remove(CAST(line AS TEXT), '$.attrs.input_tokens')")
	h.now = h.now.Add(maxWait)
	if r := h.pass(claudeCode)[0]; r.Malformed["missing_tokens"] != 1 || r.Waiting != 0 {
		t.Fatalf("report = %+v", r)
	}
}

type otherCodexKey struct{ codexTranslator }

func (o *otherCodexKey) Call(l journal.Line) (*Call, string) {
	c, reason := o.codexTranslator.Call(l)
	c.Event.EventID, _ = event.ID("codex", "otra", c.Event.EventID)
	return c, reason
}

type otherKey struct{ claudeTranslator }

func (o *otherKey) Call(l journal.Line) (*Call, string) {
	c, reason := o.claudeTranslator.Call(l)
	c.Event.EventID, _ = event.ID("claude_code", "otra", c.Event.EventID)
	return c, reason
}

// La relectura desde un día empieza en ese día de Madrid, aunque los ficheros del diario
// vayan por día UTC.
func TestRereadsFromADay(t *testing.T) {
	h := newHarness(t)
	since := time.Date(2026, 12, 23, 23, 0, 0, 0, time.UTC) // las 00:00 del 24 en Madrid
	at := []time.Time{since.Add(-time.Minute), since.Add(30 * time.Minute), since.Add(2 * time.Hour)}
	for i, when := range at { // cada una, en el fichero de su día
		h.replay([]journal.Line{{At: when, Kind: journal.Folder, Source: claudeKind, Start: when, Attrs: map[string]any{"session": "s", "cwd": "/home/ana/a"}},
			func() journal.Line { l := claudeCall("s", itoa(i), when, nil); l.At = when; return l }()})
	}
	h.now = noon
	h.pass(claudeCode)
	if n := len(h.send()); n != 3 {
		t.Fatalf("%d uses", n)
	}
	h.resync(claudeKind, since)
	h.pass(claudeCode)
	uses := h.send()
	if len(uses) != 2 || !uses[0].OccurredAt.Equal(at[1]) || !uses[1].OccurredAt.Equal(at[2]) {
		t.Fatalf("uses = %+v", uses)
	}
}

// Lo normal en un equipo: las señales de todas las herramientas en el mismo diario. Cada
// traductor cuenta las suyas y no ve las demás.
func TestToolsShareTheJournal(t *testing.T) {
	h := newHarness(t)
	h.receive(
		claudeFolder("SessionStart", "s", "", "/home/ana/a", h.now), codexCall("c", h.now, nil), claudeCall("s", "r", h.now, nil),
		codexSpan("run_sampling_request", "", "t", "/home/ana/b", h.now, h.now), codexSpan("codex.sampling", "c", "t", "", h.now, h.now),
		claudeCall("s", "r2", h.now, nil),
		vscodeChat("v", "1", h.now, nil), copilotNotice("agentStop", "v", h.now),
	)
	oc := newFakeOpencode(h)
	oc.add("o", "")
	oc.spend("o", some, h.now)
	h.receive(attemptSpan("o", "1", h.now, some, nil))
	opencode := openCode(oc, oc.clock)
	for _, tc := range []struct {
		tool  Tool
		kind  string
		calls int
		path  string
	}{{claudeCode, "claude_code", 2, "~/a"}, {codex, "codex", 1, "~/b"}, {copilot, "copilot_vscode", 1, "~/a"}, {opencode, "opencode", 1, "~/o"}} {
		// Dos pasadas: la primera llamada de una sesión de opencode sale en la segunda.
		calls, queued, waiting, odd := 0, 0, 0, 0
		for range 2 {
			waiting = 0
			for _, r := range h.pass(tc.tool) {
				calls, queued, waiting, odd = calls+r.Calls, queued+r.Queued, waiting+r.Waiting, odd+len(r.Malformed)+len(r.Unknown)
			}
		}
		uses := h.send()
		if calls != tc.calls || queued != tc.calls || waiting != 0 || odd != 0 || len(uses) != tc.calls {
			t.Errorf("%s: %d calls, %d queued, %d waiting, %d odd, %d uses", tc.kind, calls, queued, waiting, odd, len(uses))
		}
		for _, e := range uses {
			if e.Tool.Kind != tc.kind || value(e.Context.Path) != tc.path {
				t.Errorf("%s: %s in %s", tc.kind, e.Tool.Kind, value(e.Context.Path))
			}
		}
	}
}

// Un lote se corta también por los registros que no cuentan uso o son de otra
// herramienta: la memoria no depende de lo que haya entre dos llamadas.
func TestBatchesCountEveryLine(t *testing.T) {
	h := newHarness(t)
	h.receive(claudeFolder("SessionStart", "s", "", "/home/ana/a", h.now), claudeCall("s", "1", h.now, nil),
		codexCall("c", h.now, nil), codexCall("c", h.now.Add(time.Second), nil), claudeEvent("s", 1, h.now), claudeCall("s", "2", h.now, nil))
	h.runner.lines, h.runner.budget = 3, -1 // un lote por pasada
	if r := h.pass(claudeCode)[0]; r.Calls != 1 || r.Queued != 1 {
		t.Fatalf("report = %+v", r)
	}
	h.pass(claudeCode)
	h.pass(claudeCode)
	if n := len(h.send()); n != 2 {
		t.Fatalf("%d uses", n)
	}
}

// Un diario largo se traduce por partes, sin perder ni repetir nada, y una pasada no
// pasa de su tiempo: sigue la siguiente, también en una relectura y con otro daemon.
func TestLongJournalTakesSeveralPasses(t *testing.T) {
	h := newHarness(t)
	const calls = 95
	var lines []journal.Line
	for i := range calls {
		if i%10 == 0 {
			lines = append(lines, claudeFolder("SessionStart", "s"+itoa(i/10), "", "/home/ana/a", h.now))
		}
		lines = append(lines, claudeCall("s"+itoa(i/10), itoa(i), h.now, nil))
	}
	h.receive(lines...)
	pass := func() []event.UsageEvent {
		h.runner.calls, h.runner.budget = 10, -1 // un lote por pasada
		h.pass(claudeCode)
		h.restart()
		return h.send()
	}
	drain := func() (all []event.UsageEvent, passes int) {
		for passes = 0; passes < 50; passes++ {
			got := pass()
			if len(got) > 10 {
				t.Fatalf("%d uses in one batch", len(got))
			}
			if len(got) == 0 {
				break
			}
			all = append(all, got...)
		}
		return all, passes
	}
	all, passes := drain()
	unique := slices.Compact(ids(all))
	if len(all) != calls || len(unique) != calls || passes < calls/10 {
		t.Fatalf("%d uses, %d different, in %d passes", len(all), len(unique), passes)
	}
	h.resync(claudeKind, h.now.AddDate(0, 0, -1))
	again, passes := drain()
	if !slices.Equal(ids(again), ids(all)) || passes < calls/10 {
		t.Fatalf("reread: %d uses in %d passes", len(again), passes)
	}
	if n := one[int](h, "SELECT COUNT(*) FROM resync_requests"); n != 0 {
		t.Fatalf("%d rereads left", n)
	}
}

// Lo que llega del servidor se confirma al acabar, y una petición que llega a mitad de
// otra no se da por hecha con ella.
func TestRereadRequests(t *testing.T) {
	h := newHarness(t)
	h.receive(claudeFolder("SessionStart", "s", "", "/home/ana/a", h.now), claudeCall("s", "1", h.now, nil), claudeCall("s", "2", h.now, nil))
	h.pass(claudeCode)
	h.send()
	request := func(id string) {
		h.exec("INSERT INTO resync_requests (id, tool_kind, since, local, requested_at) VALUES (?, 'claude_code', '2026-12-24T00:00:00Z', 0, 'x')", id)
	}
	done := func() string {
		return one[string](h, "SELECT COALESCE(group_concat(id, ' '), '') FROM (SELECT id FROM resync_done ORDER BY id)")
	}
	request("one")
	if pending, err := h.runner.Rereads(context.Background()); err != nil || !pending {
		t.Fatalf("Rereads = %v, %v", pending, err)
	}
	h.runner.calls, h.runner.budget = 1, -1
	h.pass(claudeCode)
	request("two")
	for range 5 {
		if h.pass(claudeCode); done() != "" {
			break
		}
	}
	if done() != "one" {
		t.Fatalf("done = %q", done())
	}
	h.runner.budget = time.Minute
	h.pass(claudeCode)
	if pending, err := h.runner.Rereads(context.Background()); err != nil || pending || done() != "one two" {
		t.Fatalf("Rereads = %v, %v; done = %q", pending, err, done())
	}
	if !h.runner.Knows("codex") || h.runner.Knows("kiro") {
		t.Error("Knows")
	}
}

// Varias peticiones pendientes se hacen de una vez, desde la fecha más antigua.
func TestRereadsFromTheOldestDate(t *testing.T) {
	h := newHarness(t)
	h.receive(claudeFolder("SessionStart", "s", "", "/home/ana/a", noon.AddDate(0, 0, -3)))
	for d := range 3 {
		h.receive(claudeCall("s", itoa(d), noon.AddDate(0, 0, -d), nil))
	}
	h.pass(claudeCode)
	h.send()
	for id, days := range map[string]int{"a": 1, "b": 5} { // PendingResyncs las da por orden de id
		h.exec("INSERT INTO resync_requests (id, tool_kind, since, local, requested_at) VALUES (?, 'claude_code', ?, 0, 'x')",
			id, noon.AddDate(0, 0, -days).Format(time.RFC3339))
	}
	h.pass(claudeCode)
	if n := len(h.send()); n != 3 || one[int](h, "SELECT COUNT(*) FROM resync_done") != 2 {
		t.Fatalf("%d uses", n)
	}
}

// Una carpeta dura lo que el diario, con su día de más: quien relee desde el día más antiguo la necesita.
func TestFoldersLastAsLongAsTheJournal(t *testing.T) {
	h := newHarness(t)
	h.receive(claudeFolder("SessionStart", "old", "", "/home/ana/a", h.now), claudeFolder("SessionStart", "new", "", "/home/ana/a", h.now.AddDate(0, 0, 5)))
	h.pass(claudeCode)
	start := h.now
	for _, tc := range []struct {
		days int
		want string
	}{{31, "new old"}, {32, "new"}} {
		h.now = start.AddDate(0, 0, tc.days)
		h.receive(claudeCall("new", itoa(tc.days), h.now, nil))
		h.pass(claudeCode)
		h.pass(claudeCode)
		if got := one[string](h, "SELECT group_concat(session_id, ' ') FROM (SELECT session_id FROM session_folders ORDER BY session_id)"); got != tc.want {
			t.Fatalf("after %d days: folders of %s", tc.days, got)
		}
	}
}

func TestReport(t *testing.T) {
	h := newHarness(t)
	h.filter = channels.NewFilter([]api.Channel{{ToolKind: "claude_code", Provider: "otro"}})
	unknown := claudeCall("s", "r", noon.Add(-3*time.Minute), nil)
	n := number("5")
	unknown.Unknown = map[string]*json.Number{"new_tokens": &n, "note": nil}
	work := claudeEvent("s", 7, noon.Add(-2*time.Minute))
	work.Kind = journal.Work
	ahead := claudeEvent("s", 8, noon.Add(48*time.Hour)) // un reloj adelantado
	h.receive(claudeFolder("SessionStart", "s", "", "/home/ana/a", noon.Add(-time.Hour)), unknown, work, ahead,
		claudeCall("waits", "r", noon.Add(-time.Minute), nil), claudeCall("s", "bad", noon, map[string]any{"input_tokens": nil}))
	got := h.pass(claudeCode)[0]
	want := Report{
		Kind: "claude_code", LastSignal: noon, LastWork: noon.Add(-2 * time.Minute), LastCall: noon.Add(-time.Minute), Calls: 2, Waiting: 1,
		Discarded: map[string]int64{"anthropic": 1}, Malformed: map[string]int{"missing_tokens": 1}, Unknown: map[string]int{"new_tokens": 1, "note": 1},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got  %+v\nwant %+v", got, want)
	}
	// Un aviso no es una señal de su telemetría.
	h.receive(claudeFolder("SessionStart", "s3", "", "/home/ana/a", noon))
	if r := h.pass(claudeCode)[0]; !r.LastSignal.IsZero() || r.Waiting != 1 {
		t.Fatalf("report = %+v", r)
	}
	// Los números que no llegan se cuentan pasado un rato.
	h.receive(claudeEvent("s", 12, noon.Add(48*time.Hour)))
	h.pass(claudeCode)
	h.exec("UPDATE cursors SET state = replace(state, '\"seen\":\"', '\"seen\":\"2025-01-01T00:00:00Z\",\"x\":\"')")
	h.receive(claudeEvent("s", 13, noon.Add(48*time.Hour)))
	if r := h.pass(claudeCode)[0]; r.Missing != 3 {
		t.Fatalf("missing = %d", r.Missing)
	}
}

// fakeTool es una herramienta con lo que las demás aún no usan: señales que no llegan al
// receptor, llamadas que son copia de otra o que se miran otra vez, repo y rama sin
// carpeta, medidas en el diario y usos que ninguna señal trae.
func fakeTool(tr *fakeTranslator) Tool {
	return Tool{Source: "fake", Kinds: []string{"fake"}, Rev: 1, KeepMeasures: true, New: func() Translator { return tr }}
}

type fakeTranslator struct {
	imported []journal.Line
	extra    []event.UsageEvent
	folder   string // la de los usos de extra
	input    int    // lo que su tabla lee de más
	finished []Batch
	fail     error
	looked   int
}

func (*fakeTranslator) Kind(journal.Line) string { return "fake" }

func (*fakeTranslator) Observe(journal.Line) Observation { return Observation{} }

func (f *fakeTranslator) Call(l journal.Line) (*Call, string) {
	if text(l.Attrs, "id") == "failed" { // ni uso ni mal formada
		return nil, ""
	}
	e := fakeUse(text(l.Attrs, "id"), l.Start)
	e.Tokens.Input += f.input
	return &Call{Line: l, Event: e}, ""
}

func fakeUse(id string, at time.Time) event.UsageEvent {
	key, err := event.ID("fake", id)
	if err != nil {
		panic(err)
	}
	return event.UsageEvent{
		EventID: key, OccurredAt: at, Tool: event.Tool{Kind: "fake"}, Session: event.Session{ExternalID: "s"},
		Provider: event.Provider{Raw: "paid"}, Model: event.Model{Raw: "m"}, Tokens: event.Tokens{Input: 1, Output: 2}, Speed: "standard",
	}
}

func (f *fakeTranslator) Locate(c Call, _ []Folder, now time.Time) Answer {
	f.looked++
	switch id := text(c.Line.Attrs, "id"); {
	case strings.HasPrefix(id, "later") && !now.After(c.SeenAt): // nunca en la pasada en que llega
		return Answer{Do: Wait, Again: now}
	case strings.HasSuffix(id, "copy"):
		return Answer{Do: Drop}
	}
	return Answer{Do: Send, Folder: Folder{Repo: "github-trabajo/acme/proyecto", Branch: "main"}}
}

func (f *fakeTranslator) Import(_ context.Context, e Env) error {
	lines := f.imported
	f.imported = nil
	return errors.Join(f.fail, e.Journal.Append(lines))
}

// Finish completa los usos con lo que su señal no trae y añade los de extra. Los que ya
// salieron una vez vuelven a salir como entonces.
func (f *fakeTranslator) Finish(_ context.Context, b Batch) ([]event.UsageEvent, error) {
	if b.Tx == nil {
		return nil, errors.New("no transaction")
	}
	f.finished = append(f.finished, b)
	extra := f.extra
	f.extra = nil
	for i := range extra {
		extra[i].Context = b.Context(Folder{Path: f.folder}, extra[i].OccurredAt)
	}
	for _, uses := range [][]event.UsageEvent{b.Uses, extra} {
		for i := range uses {
			e := &uses[i]
			e.Session.ParentExternalID, e.Initiator, e.Effort = optional("padre"), event.NewInitiator("subagent"), event.NewEffort("high")
			if rev, raw, ok := b.Noted(e.EventID); ok {
				var m measures
				if err := json.Unmarshal(raw, &m); err != nil {
					return nil, err
				}
				e.ParserRev, e.Tokens = rev, m.Tokens
			}
		}
	}
	return extra, nil
}

func fakeLine(id string) journal.Line {
	return journal.Line{Kind: journal.Call, Source: "fake", Origin: journal.File, Name: "chat", Start: noon, Attrs: map[string]any{"id": id}}
}

func TestWhatOtherToolsNeed(t *testing.T) {
	h := newHarness(t)
	wt := worktree(t)
	at := time.Now().UTC() // la rama es la de esa hora
	h.now = at
	added := func() []event.UsageEvent {
		broken := fakeUse("broken", at)
		broken.Tokens.Input = -1
		return []event.UsageEvent{fakeUse("extra", at), broken}
	}
	tr := &fakeTranslator{
		imported: []journal.Line{fakeLine("sent"), fakeLine("copy"), fakeLine("later"), fakeLine("later copy"), fakeLine("failed")},
		extra:    added(), folder: wt,
		fail: errors.New("half of it"), // que falle no para la pasada
	}
	tool := fakeTool(tr)
	r := h.pass(tool)[0]
	first := h.send()
	got := map[string]string{}
	for _, e := range first {
		got[e.EventID] = value(e.Context.Repo) + " " + value(e.Context.Branch)
		if value(e.Session.ParentExternalID) != "padre" || e.Initiator.Value != "subagent" || e.Effort.Value != "high" {
			t.Errorf("not completed: %+v", e)
		}
	}
	// Sin carpeta, el alias SSH del repo se resuelve igual que el de origin.
	want := map[string]string{
		fakeUse("sent", noon).EventID: "github.com/acme/proyecto main",
		fakeUse("extra", at).EventID:  "github.com/acme/proyecto 56-cambio",
	}
	if !maps.Equal(got, want) || r.Waiting != 2 || r.Queued != 2 || !maps.Equal(r.Malformed, map[string]int{"negative_tokens": 1}) {
		t.Fatalf("uses = %v, report = %+v", got, r)
	}
	if b := tr.finished[0]; len(b.Uses) != 1 || b.Reread || tr.looked != 4 {
		t.Fatalf("batch = %+v, looked %d times", b, tr.looked)
	}
	// En la pasada siguiente se vuelven a mirar, aunque no haya llegado nada: una sale y la
	// otra resulta ser copia.
	h.now = h.now.Add(time.Second)
	r = h.pass(tool)[0]
	later := h.send()
	if len(later) != 1 || later[0].EventID != fakeUse("later", noon).EventID || r.Waiting != 0 {
		t.Fatalf("uses = %+v, report = %+v", later, r)
	}
	// Al releer con otra tabla, y sin su worktree, los usos pueden salir como la primera vez.
	must(t, os.RemoveAll(filepath.Dir(wt)))
	h.restart()
	h.pass(tool) // sus propios apuntes: después no hay nada nuevo
	tr.input, tr.extra, tool.Rev = 7, added(), 2
	h.resync("fake", noon.AddDate(0, 0, -1))
	h.pass(tool)
	if b := tr.finished[len(tr.finished)-1]; !b.Reread || len(b.Uses) != 2 {
		t.Fatalf("batch = %+v", b)
	}
	byID := func(x, y event.UsageEvent) int { return strings.Compare(x.EventID, y.EventID) }
	before, after := slices.Concat(first, later), h.send()
	slices.SortFunc(before, byID)
	slices.SortFunc(after, byID)
	if !reflect.DeepEqual(after, before) || len(h.notes()) != 3 {
		t.Fatalf("got  %+v\nwant %+v\n%d notes", after, before, len(h.notes()))
	}
}

// De un uso con varios apuntes valen el contexto del primero y las medidas del último.
func TestNotes(t *testing.T) {
	h := newHarness(t)
	tr := &fakeTranslator{imported: []journal.Line{fakeLine("a")}}
	h.pass(fakeTool(tr))
	first := h.notes()
	if len(first) != 1 || first[0].Rev != 1 || !strings.Contains(string(first[0].Measures), `"tokens":{"cacheRead":0`) || first[0].Path != nil {
		t.Fatalf("notes = %+v", first)
	}
	second := first[0]
	second.Rev, second.Branch, second.Measures = 2, optional("otra"), []byte(`{"tokens":{}}`)
	must(t, journal.NewWriter(h.dir, daemonProcess).Append([]journal.Line{
		{Kind: journal.Usage, Source: "fake", Use: &second}, {Kind: journal.Usage, Source: "claude_code", Use: &journal.Use{Event: "x"}},
	}))
	n, err := loadNotes(h.dir, "fake", nil, time.Time{})
	must(t, err)
	got := n.byEvent[second.Event]
	if len(n.byEvent) != 1 || value(got.context.Branch) != "main" || got.rev != 2 || string(got.measures) != `{"tokens":{}}` {
		t.Fatalf("note = %+v", got)
	}
}

// En reposo, una pasada no escribe nada.
func TestNothingNewWritesNothing(t *testing.T) {
	h := newHarness(t)
	h.replay(fixture(t, claudeKind, "tool"))
	for range 3 { // la última lee ya sus propios apuntes
		h.pass(claudeCode)
	}
	before := one[string](h, "SELECT group_concat(updated_at || position || state) FROM cursors")
	h.now = h.now.Add(time.Minute)
	h.pass(claudeCode)
	if after := one[string](h, "SELECT group_concat(updated_at || position || state) FROM cursors"); after != before {
		t.Fatalf("cursor written again:\n%s\n%s", before, after)
	}
}

// Un mes de uso intenso: la memoria no crece con el diario, solo con los apuntes.
func BenchmarkThirtyDays(b *testing.B) {
	const days, perDay = 30, 5000
	h := newHarness(b)
	for d := range days {
		day := noon.AddDate(0, 0, d-days)
		var lines []journal.Line
		for i := range perDay {
			s := fmt.Sprintf("s%d-%d", d, i/200)
			if i%200 == 0 {
				lines = append(lines, claudeFolder("SessionStart", s, "", "/home/ana/a", day))
			}
			for k := range 7 {
				lines = append(lines, claudeEvent(s, i*8+k, day))
			}
			lines = append(lines, claudeCall(s, itoa(i), day, map[string]any{"event.sequence": number(itoa(i*8 + 7))}))
		}
		for i := range lines {
			lines[i].At = day
		}
		h.replay(lines)
	}
	h.now = noon
	b.ReportAllocs()
	b.ResetTimer()
	passes := 0
	for b.Loop() {
		h.exec("DELETE FROM cursors")
		h.exec("DELETE FROM outbox")
		for one[int](h, "SELECT COUNT(*) FROM outbox") < days*perDay {
			start := time.Now()
			h.pass(claudeCode)
			passes++
			if took := time.Since(start); took > passBudget+5*time.Second {
				b.Fatalf("a pass took %s", took)
			}
		}
	}
	b.ReportMetric(float64(passes)/float64(b.N), "passes")

}
