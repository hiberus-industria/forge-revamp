package translate

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"math"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/api"
	"github.com/hiberus-industria/forge/cli/internal/channels"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// look es lo que contestaba el servicio de una sesión en un momento de la captura.
type look struct {
	At     time.Time `json:"at"`
	Active bool      `json:"active"`
	Data   struct {
		ID       string `json:"id"`
		Parent   string `json:"parentID"`
		Location struct {
			Directory string `json:"directory"`
		} `json:"location"`
		Model struct {
			ID       string `json:"id"`
			Provider string `json:"providerID"`
			Variant  string `json:"variant"`
		} `json:"model"`
		Time struct {
			Created int64 `json:"created"`
			Busy    int64 `json:"busy"`
			Idle    int64 `json:"idle"`
		} `json:"time"`
		Tokens opencode.Tokens `json:"tokens"`
		Cost   float64         `json:"cost"`
	} `json:"data"`
}

func (l look) total() spend {
	t := l.Data.Tokens
	return spend{t.Input, t.Output + t.Reasoning, t.Cache.Read, t.Cache.Write, l.Data.Cost}
}

// recorded contesta lo que contestaba el servicio a la hora del reloj.
type recorded struct {
	h       *harness
	looks   []look
	stopped bool
}

func (r *recorded) clock() time.Time { return r.h.now }

func (r *recorded) at() map[string]look {
	out := map[string]look{}
	for _, l := range r.looks {
		if !l.At.After(r.h.now) {
			out[l.Data.ID] = l
		}
	}
	return out
}

func (r *recorded) Running(context.Context) (opencode.Conn, bool, error) {
	return opencode.Conn{}, !r.stopped, nil
}

func (r *recorded) Active(context.Context, opencode.Conn) (map[string]bool, error) {
	out := map[string]bool{}
	for id, l := range r.at() {
		if l.Active {
			out[id] = true
		}
	}
	return out, nil
}

func (r *recorded) Session(_ context.Context, _ opencode.Conn, id string) (opencode.Session, error) {
	l, ok := r.at()[id]
	if !ok {
		return opencode.Session{}, errors.New("not recorded yet")
	}
	d := l.Data
	return opencode.Session{
		Parent: d.Parent, Directory: d.Location.Directory, Provider: d.Model.Provider, Model: d.Model.ID, Variant: d.Model.Variant, Tokens: d.Tokens, Cost: d.Cost,
		Created: time.UnixMilli(d.Time.Created), Busy: time.UnixMilli(d.Time.Busy), Idle: time.UnixMilli(d.Time.Idle),
	}, nil
}

func looks(t testing.TB, name string) []look {
	return jsonLines(t, filepath.Join(fixtureDir(), opencodeKind, name, "sessions.jsonl"), func(b []byte) (l look, err error) {
		return l, json.Unmarshal(b, &l)
	})
}

func (h *harness) activate(at time.Time) {
	h.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('activated_at.opencode', ?)", at.Format(time.RFC3339Nano))
}

func bySession(uses []event.UsageEvent) map[string]spend {
	out := map[string]spend{}
	for _, e := range uses {
		out[e.Session.ExternalID] = out[e.Session.ExternalID].plus(spendOf(e))
	}
	return out
}

func compactions(uses []event.UsageEvent) (out []event.UsageEvent) {
	for _, e := range uses {
		if e.Initiator != nil && e.Initiator.Value == "compaction" {
			out = append(out, e)
		}
	}
	return out
}

// Señales de opencode 2.5.0 y lo que contestaba su servicio: la suma de los usos de cada
// sesión es su total, y cada compactación es lo que gastó. Preguntando después de cada
// paso, como si la pasada cayera ahí, y una sola vez al final.
func TestOpencodeMatchesItsTotals(t *testing.T) {
	want := map[string]struct {
		compactions int // preguntando después de cada paso
		uncounted   int // llamadas que sirvió el modelo y opencode no cuenta: se cortaron
		title       int // llamadas de título de una sesión que no compacta
	}{
		"compact-manual": {compactions: 2}, "compact-auto": {compactions: 1}, "compact-background": {compactions: 1},
		"compact-unused": {compactions: 1}, "compact-replaced": {compactions: 2}, "compact-overtaken": {compactions: 1, uncounted: 1},
		"compact-stopped": {uncounted: 1}, "compact-failed": {}, "compact-broken": {compactions: 1},
		"compact-default": {compactions: 1},
		"cancel":          {uncounted: 2}, "title": {title: 1}, "tool": {}, "subagent": {}, "resume": {}, "failed": {}, "move": {},
	}
	names := cases(t, opencodeKind)
	if len(names) != len(want) {
		t.Fatalf("cases = %v", names)
	}
	for _, name := range names {
		for _, often := range []bool{true, false} {
			t.Run(name+map[bool]string{true: " step by step", false: " at the end"}[often], func(t *testing.T) {
				h := newHarness(t)
				lines, seen := fixture(t, opencodeKind, name), looks(t, name)
				oc := &recorded{h: h, looks: seen}
				tool := openCode(oc, oc.clock)
				h.activate(lines[0].Start.Add(-time.Hour))
				var uses []event.UsageEvent
				var last Report
				malformed := 0
				pass := func(at time.Time) {
					h.now = at
					last = h.pass(tool)[0]
					malformed += len(last.Malformed) + len(last.Unknown)
					uses = append(uses, h.send()...)
				}
				end := lines[len(lines)-1].At.Add(time.Second)
				if often {
					for _, l := range seen {
						// Lo que había acabado al preguntar, aunque llegue en los segundos siguientes.
						got, rest := []journal.Line{{Kind: journal.Work, Source: opencodeKind, At: l.At}}, []journal.Line(nil)
						for _, x := range lines {
							if x.End.After(l.At) || x.At.After(l.At.Add(6*time.Second)) {
								rest = append(rest, x)
							} else {
								got = append(got, x)
							}
						}
						lines = rest
						h.replay(got)
						pass(l.At)        // lee las señales
						pass(l.At)        // pregunta
						oc.stopped = true // que no conteste ya lo de después
						pass(l.At.Add(settleAfter))
						oc.stopped = false
					}
				}
				if len(lines) > 0 {
					h.replay(lines)
				}
				for i := range 3 {
					pass(end.Add(time.Duration(i) * time.Minute))
				}
				w := want[name]
				if last.Waiting != 0 || malformed != 0 {
					t.Errorf("report = %+v, %d malformed", last, malformed)
				}
				got := bySession(uses)
				totals := map[string]spend{}
				for _, l := range seen {
					totals[l.Data.ID] = l.total()
				}
				for id, total := range totals {
					if rest := total.minus(got[id]); (rest != spend{}) != (w.title > 0) {
						t.Errorf("%s: %+v without counting", id, rest)
					}
				}
				if n := len(compactions(uses)); often && n != w.compactions || n > w.compactions || n == 0 && w.compactions > 0 {
					t.Errorf("%d compactions", n)
				}
				missing, extra := takeAway(servedCalls(t, opencodeKind, name), uses)
				if name == "compact-broken" { // dos llamadas en una compactación
					if len(missing) != 2 || len(extra) != 1 || missing[0].Out+missing[1].Out != extra[0].Tokens.Output {
						t.Errorf("missing %+v, extra %+v", missing, extra)
					}
				} else if often && (len(missing) != w.uncounted+w.title || len(extra) != 0) {
					t.Errorf("missing %+v, extra %+v", missing, extra)
				}
				for i, e := range uses {
					folder := "~/proyecto"
					if name == "move" && (i > 0 || !often) { // preguntando al final solo se sabe la última
						folder = "~/proyecto/sub"
					}
					child := e.Session.ParentExternalID != nil
					initiator := map[bool]string{true: "subagent", false: "agent"}[child]
					if len(compactions([]event.UsageEvent{e})) == 0 && e.Initiator.Value != initiator || value(e.Context.Path) != folder || e.Provider.Raw != "mock" || e.Tool.Version == nil {
						t.Errorf("use = %+v", e)
					}
				}
				if name == "subagent" && len(got) != 2 {
					t.Errorf("sessions = %v", got)
				}
			})
		}
	}
}

func TestSettle(t *testing.T) {
	calls := spend{100, 10, 30, 5, 0.3}
	more := calls.plus
	for name, tc := range map[string]struct {
		total, counted spend
		needsBaseline  bool
		rest           spend
		to             settlement
	}{
		"a compaction":                  {total: more(spend{50, 20, 5, 1, 0.2}), counted: calls, rest: spend{50, 20, 5, 1, 0.2}, to: toCompaction},
		"free of charge":                {total: more(spend{50, 20, 0, 0, 0}), counted: calls, rest: spend{50, 20, 0, 0, 0}, to: toCompaction},
		"only cached input":             {total: more(spend{0, 0, 9, 0, 0}), counted: calls, rest: spend{0, 0, 9, 0, 0}, to: toCompaction},
		"nothing was spent":             {total: calls, counted: calls, to: nothingLeft},
		"the cost does not add up to 0": {total: more(spend{cost: 0.1 + 0.2 - 0.3}), counted: calls, to: nothingLeft},
		"nor below it":                  {total: more(spend{cost: 0.3 - 0.1 - 0.2}), counted: calls, to: nothingLeft},
		"before Forge":                  {total: more(spend{7, 7, 7, 7, 7}), counted: calls, needsBaseline: true, rest: spend{7, 7, 7, 7, 7}, to: toBaseline},
		"nothing before Forge":          {total: calls, counted: calls, needsBaseline: true, to: toBaseline},
		"fewer tokens of one kind":      {total: more(spend{50, -1, 5, 1, 0.2}), counted: calls, to: belowCounted},
		"a lower cost":                  {total: more(spend{50, 20, 5, 1, -0.000001}), counted: calls, to: belowCounted},
		"below, and before Forge":       {total: more(spend{input: -1}), counted: calls, needsBaseline: true, to: belowCounted},
	} {
		rest, to := settle(tc.total, tc.counted, tc.needsBaseline)
		if to != tc.to || rest != tc.rest {
			t.Errorf("%s: %+v, %d", name, rest, to)
		}
	}
	// El resto de una resta que acababa en medio nanodólar no es ni gasto ni deuda.
	for n := 1; n < 2000; n += 2 {
		total := spend{input: n, cost: 1 + float64(n)*0.0375/1e6}
		first, _ := settle(total, spend{cost: 1}, false)
		if rest, to := settle(total, spend{cost: 1}.plus(first), false); to != nothingLeft {
			t.Fatalf("%d tokens: %+v, %d", n, rest, to)
		}
	}
}

// oneSession es un opencode con una sesión y una pasada cada minuto.
type oneSession struct {
	*harness
	oc    *fakeOpencode
	s     *fakeSession
	tool  Tool
	uses  []event.UsageEvent
	last  Report
	spans int
}

func newOneSession(t *testing.T) *oneSession {
	h := newHarness(t)
	oc := newFakeOpencode(h)
	h.activate(noon)
	h.now = noon.Add(time.Minute)
	return &oneSession{harness: h, oc: oc, s: oc.add("s", ""), tool: openCode(oc, oc.clock)}
}

// after es una pasada cuando ha pasado un rato.
func (o *oneSession) after(d time.Duration) []event.UsageEvent {
	o.t.Helper()
	o.now = o.now.Add(d)
	o.last = o.pass(o.tool)[0]
	got := o.send()
	o.uses = append(o.uses, got...)
	return got
}

func (o *oneSession) span() string { o.spans++; return "0" + itoa(o.spans) }

func (o *oneSession) call(s spend) journal.Line {
	o.oc.spend("s", s, o.now)
	return attemptSpan("s", o.span(), o.now, s, nil)
}

func (o *oneSession) compaction(s spend) []journal.Line {
	o.s.total = o.s.total.plus(s)
	id := o.span()
	return []journal.Line{compileSpan("s", id, o.now), compactionSpan("SessionCompaction.compact", "s", id, o.now)}
}

func (o *oneSession) passes(n int) []event.UsageEvent {
	o.t.Helper()
	var got []event.UsageEvent
	for range n {
		got = append(got, o.after(time.Minute)...)
	}
	return got
}

var some = spend{100, 10, 30, 5, 0.25}

func TestOpencodeCall(t *testing.T) {
	call := func(extra map[string]any) (*Call, string) {
		return (&opencodeTranslator{}).Call(attemptSpan("s", "0a", noon, some, extra))
	}
	c, reason := call(nil)
	id, _ := event.ID("opencode", "f0", "0a")
	want := event.UsageEvent{
		EventID: id, OccurredAt: noon, Tool: event.Tool{Kind: "opencode", Version: optional("2.5.0")}, Session: event.Session{ExternalID: "s"},
		Provider: event.Provider{Raw: "mock"}, Model: event.Model{Raw: "m"}, Tokens: event.Tokens{Input: 100, Output: 10, CacheRead: 30, CacheWrite5M: 5},
		Reported: event.Reported{CostUSD: &some.cost}, Speed: "standard",
	}
	ms := 1000
	want.DurationMs = &ms
	if reason != "" || !reflect.DeepEqual(c.Event, want) {
		t.Errorf("got  %+v, %q\nwant %+v", c.Event, reason, want)
	}
	// El coste va tal cual, también a 0; los créditos, solo con Copilot y si cuesta.
	for _, tc := range []struct {
		provider, cost string
		credits        float64
	}{{"github-copilot", "0.25", 25}, {"github-copilot", "0", 0}, {"mock", "0.25", 0}, {"mock", "0", 0}} {
		c, _ := call(map[string]any{"gen_ai.provider.name": tc.provider, "opencode.usage.cost_usd": number(tc.cost)})
		r := c.Event.Reported
		if r.CostUSD == nil || (r.Credits != nil) != (tc.credits > 0) || r.Credits != nil && *r.Credits != tc.credits {
			t.Errorf("%+v: %+v", tc, r)
		}
	}
	if c, _ := call(map[string]any{"opencode.usage.cost_usd": nil}); c.Event.Reported.CostUSD != nil {
		t.Error("a cost out of nowhere")
	}
	noTokens := map[string]any{"gen_ai.usage.input_tokens": nil, "gen_ai.usage.output_tokens": nil}
	with := func(k string, v any) map[string]any { m := maps.Clone(noTokens); m[k] = v; return m }
	for name, tc := range map[string]struct {
		extra map[string]any
		want  string
	}{
		"failed": {with("error.type", true), ""}, "cut": {with("effect.fiber.interrupted", true), ""},
		"not cut": {with("effect.fiber.interrupted", false), malformedTokens}, "no tokens": {noTokens, malformedTokens},
		"no session": {map[string]any{"session.id": nil}, malformedKey}, "more cache than input": {map[string]any{"gen_ai.usage.input_tokens": number("34")}, malformedCache},
	} {
		if c, reason := call(tc.extra); c != nil || reason != tc.want {
			t.Errorf("%s: %v, %q", name, c, reason)
		}
	}
	if c, _ := call(map[string]any{"effect.fiber.interrupted": true}); c == nil { // con una herramienta en marcha
		t.Error("cut with tokens does not count")
	}
	l := attemptSpan("s", "0a", noon, some, nil)
	l.End = time.Time{}
	if _, reason := (&opencodeTranslator{}).Call(l); reason != malformedTime {
		t.Errorf("without an end: %q", reason)
	}
}

// La carpeta, el esfuerzo y la sesión padre salen de session.get, en la pasada siguiente
// para una sesión nueva y en la misma después, sin volver a preguntar.
func TestOpencodeAsksOnlyWhenNeeded(t *testing.T) {
	o := newOneSession(t)
	o.s.parent = "padre"
	o.passes(2)
	if o.oc.asked != 0 {
		t.Fatal("asked for nothing")
	}
	o.receive(o.call(some))
	if got := o.passes(1); len(got) != 0 || o.last.Waiting != 1 {
		t.Fatalf("uses = %+v", got)
	}
	got := o.passes(1)
	if len(got) != 1 || value(got[0].Context.Path) != "~/s" || value(got[0].Session.ParentExternalID) != "padre" || got[0].Initiator.Value != "subagent" || got[0].Effort.Value != "high" {
		t.Fatalf("uses = %+v", got)
	}
	asked := o.oc.asked
	other := o.call(some)
	other.Attrs["gen_ai.request.model"] = "otro" // el esfuerzo de un modelo no es el de otro
	o.receive(other)
	if got := o.passes(3); len(got) != 1 || got[0].Effort != nil || o.oc.asked != asked {
		t.Fatalf("uses = %+v, asked %d times", got, o.oc.asked-asked)
	}
	// La respuesta queda en el diario, con el total en las unidades del contrato.
	var answers []journal.Line
	r := journal.NewReader(o.dir, nil, time.Time{})
	defer r.Close()
	for r.Next() {
		if l := r.Line(); l.Kind == journal.Session {
			answers = append(answers, l)
		}
	}
	if len(answers) != 1 || answeredTotal(answers[0]) != some || answers[0].Attrs["idle"] != true {
		t.Fatalf("answers = %+v", answers)
	}
}

// Dos compactaciones y un mensaje sin compactar: cada gasto, una vez. Volver a traducirla
// no cambia nada, tampoco con otra tabla, y la siguiente sigue siendo exacta.
func TestOpencodeRereadsACompactedSession(t *testing.T) {
	o := newOneSession(t)
	first, second := spend{900, 80, 3, 2, 1.5}, spend{700, 60, 1, 0, 0.75}
	o.receive(append(o.compaction(first), o.call(some))...)
	o.passes(3)
	o.receive(compactionSpan("SessionCompaction.compact", "s", o.span(), o.now), o.call(some)) // sin compactar
	o.passes(1)
	o.receive(o.compaction(second)...)
	o.passes(3)
	got := compactions(o.uses)
	if len(got) != 2 || spendOf(got[0]) != first || spendOf(got[1]) != second || got[0].Provider.Raw != "mock" || got[0].Model.Raw != "m" ||
		got[0].Effort.Value != "high" || got[0].DurationMs != nil || value(got[0].Context.Path) != "~/s" || got[0].ParserRev != 1 {
		t.Fatalf("compactions = %+v", got)
	}
	if o.s.total.minus(bySession(o.uses)["s"]) != (spend{}) || o.last.Waiting != 0 {
		t.Fatalf("uses = %+v", o.uses)
	}

	// La persona cambia de proveedor y de esfuerzo, y Forge se entera al preguntar otra vez.
	before := slices.Clone(o.uses)
	o.s.provider, o.s.variant = "otro", "low"
	o.receive(o.compaction(spend{})...)
	if got := o.passes(3); len(got) != 0 || one[string](o.harness, "SELECT provider FROM session_totals") != "otro" {
		t.Fatalf("uses = %+v", got)
	}
	asked := o.oc.asked
	plain, fixed := o.tool, o.tool
	fixed.Rev, fixed.New = 2, func() Translator { return &shortTable{plain.New().(*opencodeTranslator)} }
	for _, tool := range []Tool{plain, fixed} {
		o.tool = tool
		o.resync(opencodeKind, noon.AddDate(0, 0, -1))
		again := o.passes(1)
		byID := func(x, y event.UsageEvent) int { return strings.Compare(x.EventID, y.EventID) }
		slices.SortFunc(before, byID)
		slices.SortFunc(again, byID)
		if !reflect.DeepEqual(again, before) {
			t.Fatalf("rev %d:\n%+v\n%+v", tool.Rev, again, before)
		}
	}
	if o.passes(2); o.oc.asked != asked {
		t.Fatal("asks again for what is settled")
	}
	o.tool = plain
	third := spend{500, 50, 0, 0, 0.5}
	o.receive(o.compaction(third)...)
	if got := o.passes(3); len(got) != 1 || spendOf(got[0]) != third {
		t.Fatalf("the next compaction = %+v", got)
	}
}

// Sin compactar, una tabla corregida corrige los usos y, con ellos, lo ya contado.
func TestOpencodeCorrectsWhatIsCounted(t *testing.T) {
	o := newOneSession(t)
	good := o.tool
	o.tool.New = func() Translator { return &shortTable{good.New().(*opencodeTranslator)} }
	o.receive(o.call(some))
	o.passes(2)
	o.s.variant = "low" // y Forge lo sabe por una compactación que no gastó
	o.receive(o.compaction(spend{})...)
	o.s.total.input-- // lo que la tabla cuenta de menos: si no, sería de la compactación
	o.passes(3)
	o.s.total.input++
	o.tool = good
	o.tool.Rev = 2
	o.resync(opencodeKind, noon.AddDate(0, 0, -1))
	got := o.passes(1)
	if len(got) != 1 || got[0].ParserRev != 2 || spendOf(got[0]) != some || got[0].Effort.Value != "high" || one[string](o.harness, "SELECT effort FROM session_totals") != "low" {
		t.Fatalf("reread = %+v", got)
	}
	o.receive(o.compaction(spend{input: 9})...)
	if got := compactions(o.passes(3)); len(got) != 1 || got[0].Tokens.Input != 9 {
		t.Fatalf("compactions = %+v", got)
	}
}

// Los usos que descarta su canal están contados, y con sus medidas en el diario: si no,
// se cobrarían en la compactación. Al mapear el canal, salen.
func TestOpencodeCountsWhatItsChannelDiscards(t *testing.T) {
	o := newOneSession(t)
	o.filter = channels.NewFilter([]api.Channel{{ToolKind: "opencode", Provider: "github-copilot"}})
	o.receive(append(o.compaction(spend{input: 40, cost: 2}), o.call(some))...)
	if got := o.passes(3); len(got) != 0 || one[int](o.harness, "SELECT count FROM discarded_channels") != 2 {
		t.Fatalf("uses = %+v", got)
	}
	notes := o.notes()
	if len(notes) != 2 || !strings.Contains(string(notes[0].Measures), `"input":100`) || !strings.Contains(string(notes[1].Measures), `"input":40`) || notes[0].Rev != 1 {
		t.Fatalf("notes = %+v", notes)
	}
	o.filter = everything
	o.resync(opencodeKind, noon.AddDate(0, 0, -1))
	if got := o.passes(1); len(got) != 2 || o.s.total.minus(bySession(got)["s"]) != (spend{}) {
		t.Fatalf("uses = %+v", got)
	}
}

// Una sesión anterior a la activación no mete lo que gastó antes, compacte o no; sin la
// hora de activación, ninguna. Lo que gasta después, sí.
func TestOpencodeBaseline(t *testing.T) {
	for name, activated := range map[string]time.Time{"started before": noon.Add(2 * time.Minute), "not known": {}} {
		t.Run(name, func(t *testing.T) {
			o := newOneSession(t)
			o.exec("DELETE FROM settings")
			if !activated.IsZero() {
				o.activate(activated)
			}
			o.s.total = spend{5000, 500, 50, 5, 50}
			o.now = noon.Add(3 * time.Minute)
			o.receive(append(o.compaction(spend{input: 7}), o.call(some))...) // la primera vez que queda libre
			o.s.active = true
			o.passes(3)
			o.s.active = false
			if got := o.passes(3); len(compactions(o.uses)) != 0 || len(o.uses) != 1 || len(got) != 0 || o.last.Waiting != 0 {
				t.Fatalf("uses = %+v, report = %+v", o.uses, o.last)
			}
			asked := o.oc.asked
			o.receive(o.call(some))
			if o.passes(3); o.oc.asked != asked {
				t.Fatal("asks for the baseline again")
			}
			o.receive(o.compaction(spend{input: 11, cost: 0.5})...)
			if got := o.passes(3); len(got) != 1 || spendOf(got[0]) != (spend{input: 11, cost: 0.5}) {
				t.Fatalf("second compaction = %+v", got)
			}
			// Se desinstala, se sigue usando y se vuelve a instalar: lo de en medio, tampoco.
			o.s.total = o.s.total.plus(spend{input: 9999})
			o.activate(o.now)
			asked = o.oc.asked
			if o.passes(2); o.oc.asked != asked {
				t.Fatal("asks for a session that is not used")
			}
			o.now = o.now.Add(time.Minute)
			o.receive(o.call(some))
			o.passes(3)
			o.receive(o.compaction(spend{input: 13})...)
			if got := compactions(o.passes(3)); len(got) != 1 || got[0].Tokens.Input != 13 {
				t.Fatalf("after installing again = %+v", got)
			}
		})
	}
}

// Con el servicio parado se espera hasta 24 h: la llamada sale entonces sin carpeta, y
// la compactación, con la siguiente.
func TestOpencodeServiceStopped(t *testing.T) {
	o := newOneSession(t)
	o.oc.stopped = true
	o.receive(append(o.compaction(spend{input: 7}), o.call(some))...)
	o.passes(1)
	seen := o.now
	o.now = seen.Add(maxWait - 2*time.Minute)
	if got := o.passes(1); len(got) != 0 || o.last.Waiting != 2 {
		t.Fatalf("after 23 h: %+v, %+v", got, o.last)
	}
	got := o.passes(1)
	if len(got) != 1 || got[0].Context != (event.Context{}) || got[0].Initiator != nil || spendOf(got[0]) != some || o.last.Waiting != 0 {
		t.Fatalf("after 24 h: %+v, %+v", got, o.last)
	}
	// Una caída que se arregla no pierde nada, y volver a traducir no le pone otra sesión padre.
	o.oc.stopped = false
	o.s.parent = "padre"
	o.receive(append(o.compaction(spend{input: 5}), o.call(some))...)
	if got := compactions(o.passes(3)); len(got) != 1 || got[0].Tokens.Input != 12 {
		t.Fatalf("compactions = %+v", got)
	}
	o.resync(opencodeKind, noon.AddDate(0, 0, -1))
	for _, e := range o.passes(1) {
		if (e.Session.ParentExternalID == nil) != (e.Context.Path == nil) {
			t.Errorf("use = %+v", e)
		}
	}
}

// Si opencode dice menos de lo contado no se inventa un uso, y se dice una sola vez.
func TestOpencodeTotalBelowCounted(t *testing.T) {
	o := newOneSession(t)
	o.receive(append(o.compaction(spend{}), o.call(some))...)
	o.s.total.output -= 3
	malformed := 0
	for range 8 {
		if got := compactions(o.passes(1)); len(got) != 0 {
			t.Fatalf("compactions = %+v", got)
		}
		malformed += o.last.Malformed["total_below_counted"]
	}
	if malformed != 1 || o.last.Waiting != 0 {
		t.Fatalf("%d malformed, report = %+v", malformed, o.last)
	}
	if n := one[int](o.harness, "SELECT SUM(output) FROM session_calls"); n != some.output {
		t.Errorf("counted %d", n)
	}
}

// Mientras compacta en segundo plano la sesión no sale como activa: lo que la detecta es
// su span, que llega al acabar, aunque sean varias pasadas después que el de su llamada.
func TestOpencodeSlowCompaction(t *testing.T) {
	o := newOneSession(t)
	o.receive(o.call(some))
	o.passes(2)
	o.receive(compileSpan("s", "bb", o.now))
	if got := o.passes(5); len(got) != 0 || o.last.Waiting != 0 {
		t.Fatalf("uses = %+v", got)
	}
	o.restart()
	o.s.total = o.s.total.plus(spend{input: 7})
	o.receive(compactionSpan("SessionCompaction.background", "s", "bb", o.now), compactionSpan("SessionCompaction.compact", "s", "cc", o.now))
	if got := o.passes(5); len(got) != 1 || got[0].Tokens.Input != 7 || o.last.Waiting != 0 {
		t.Fatalf("uses = %+v, report = %+v", got, o.last)
	}
}

// Varias compactaciones sin quedar libre: todo va en la última.
func TestOpencodeCompactionsInARow(t *testing.T) {
	o := newOneSession(t)
	o.s.active = true
	o.receive(append(o.compaction(spend{input: 7}), o.call(some))...)
	o.passes(3)
	last := o.now
	o.receive(o.compaction(spend{input: 5})...)
	gets := o.oc.gets
	if got := o.passes(5); len(got) != 0 || o.last.Waiting != 2 || o.oc.gets != gets {
		t.Fatalf("while busy: %+v, %+v, asked %d times", got, o.last, o.oc.gets-gets)
	}
	o.s.active = false
	if got := o.passes(3); len(got) != 1 || got[0].Tokens.Input != 12 || !got[0].OccurredAt.Equal(last) || o.last.Waiting != 0 {
		t.Fatalf("uses = %+v", got)
	}
	// La primera no vuelve a esperar nada al releer el diario.
	asked := o.oc.asked
	o.resync(opencodeKind, noon.AddDate(0, 0, -1))
	if got := o.passes(3); len(got) != 2 || o.last.Waiting != 0 || o.oc.asked != asked {
		t.Fatalf("reread = %+v, %+v", got, o.last)
	}
}

// Entre preguntar y restar se deja tiempo a los spans que venían de camino: una llamada
// que llega 20 s después sale como tal, y no dentro de la compactación. La que llega más
// tarde ya va en ella, y no se cuenta otra vez.
func TestOpencodeSpansOnTheirWay(t *testing.T) {
	o := newOneSession(t)
	o.receive(append(o.compaction(spend{input: 7}), o.call(some))...)
	o.passes(1)
	late, tooLate := o.call(some), o.call(spend{input: 3})
	o.after(time.Second) // pregunta
	o.after(10 * time.Second)
	o.receive(late)
	o.after(10 * time.Second)
	if got := compactions(o.after(15 * time.Second)); len(got) != 1 || got[0].Tokens.Input != 10 {
		t.Fatalf("compactions = %+v", got)
	}
	o.receive(tooLate)
	if got := o.passes(2); len(got) != 0 {
		t.Fatalf("counted twice: %+v", got)
	}
}

// Un corte deja apuntada en el diario una compactación que no llegó a salir. Al repetir la
// resta vale lo que ha llegado entretanto, y no lo apuntado: el gasto puede ser de otra
// compactación o de una llamada.
func TestOpencodeCutWhileSettling(t *testing.T) {
	for name, tc := range map[string]struct {
		later func(o *oneSession, first []journal.Line) []journal.Line // en el equipo, antes del corte
		input int
	}{
		"another compaction": {func(o *oneSession, _ []journal.Line) []journal.Line { return o.compaction(spend{input: 5}) }, 12},
		"a call, and the same signal again": {func(o *oneSession, first []journal.Line) []journal.Line {
			return append([]journal.Line{o.call(spend{input: 5})}, first...)
		}, 7},
	} {
		t.Run(name, func(t *testing.T) {
			o := newOneSession(t)
			o.receive(o.call(some))
			o.passes(2)
			first := o.compaction(spend{input: 7})
			o.now = o.now.Add(time.Second)
			later := tc.later(o, first)
			o.receive(first...)
			o.passes(2)
			o.exec("CREATE TRIGGER cut BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'cut'); END")
			o.now = o.now.Add(time.Minute)
			if _, err := o.runner.Pass(context.Background(), o.tool, o.filter, true); err == nil {
				t.Fatal("the pass did not fail")
			}
			o.exec("DROP TRIGGER cut")
			o.restart()
			o.receive(later...)
			o.passes(3)
			if got := compactions(o.uses); len(got) != 1 || got[0].Tokens.Input != tc.input || o.s.total.minus(bySession(o.uses)["s"]) != (spend{}) {
				t.Fatalf("uses = %+v", o.uses)
			}
			o.resync(opencodeKind, noon.AddDate(0, 0, -1))
			if again := o.passes(1); len(again) != len(o.uses)-len(again) || o.s.total.minus(bySession(again)["s"]) != (spend{}) {
				t.Fatalf("reread = %+v", again)
			}
		})
	}
}

// Una sesión por la que el servicio no sabe contestar no deja a las demás esperando.
func TestOpencodeOneSessionFails(t *testing.T) {
	o := newOneSession(t)
	o.oc.add("a", "").broken = true // se pregunta antes por ella
	o.receive(attemptSpan("a", "aa", o.now, some, nil), o.call(some))
	if got := o.passes(2); len(got) != 1 || got[0].Session.ExternalID != "s" || o.last.Waiting != 1 {
		t.Fatalf("uses = %+v, report = %+v", got, o.last)
	}
}

// Una sesión que empieza a responder mientras Forge pregunta: el total ya puede llevar
// una llamada cuyo span no ha acabado. No sirve para restar.
func TestOpencodeStartsWhileAsking(t *testing.T) {
	o := newOneSession(t)
	o.receive(append(o.compaction(spend{input: 7}), o.call(some))...)
	o.passes(1)
	o.oc.race = func() { o.s.active, o.s.total = true, o.s.total.plus(spend{input: 3}) }
	o.passes(2)
	o.s.active = false
	o.receive(attemptSpan("s", o.span(), o.now, spend{input: 3}, nil))
	o.passes(3)
	if o.s.total.minus(bySession(append(o.uses, o.send()...))["s"]) != (spend{}) || compactions(o.uses)[0].Tokens.Input != 7 {
		t.Fatalf("uses = %+v", o.uses)
	}
}

// Una señal repetida días después, ya con otra tabla y con la carpeta que entonces no se
// supo: el servidor no admitiría el cambio, así que no lo lleva.
func TestOpencodeRepeatedSignal(t *testing.T) {
	o := newOneSession(t)
	call := o.call(some)
	o.oc.stopped = true
	o.receive(call)
	o.passes(1)
	o.now = o.now.Add(maxWait)
	if got := o.passes(1); len(got) != 1 || got[0].Context.Path != nil {
		t.Fatalf("uses = %+v", got)
	}
	o.oc.stopped = false
	o.receive(o.call(some))
	o.passes(2)
	good := o.tool
	o.tool.Rev, o.tool.New = 2, func() Translator { return &shortTable{good.New().(*opencodeTranslator)} }
	o.receive(call)
	if got := o.passes(1); len(got) != 1 || got[0].ParserRev != 1 || one[int](o.harness, "SELECT SUM(input) FROM session_calls") != 2*some.input {
		t.Fatalf("uses = %+v", got)
	}
}

// Sin poder leer cuándo se activó no se resta: una línea base se tragaría el gasto.
func TestOpencodeCannotReadItsActivation(t *testing.T) {
	o := newOneSession(t)
	o.receive(append(o.compaction(spend{input: 7}), o.call(some))...)
	o.passes(2)
	o.exec("ALTER TABLE settings RENAME TO away")
	if got := o.passes(2); len(got) != 0 {
		t.Fatalf("uses = %+v", got)
	}
	o.exec("ALTER TABLE away RENAME TO settings")
	if got := o.passes(1); len(got) != 1 || got[0].Tokens.Input != 7 {
		t.Fatalf("uses = %+v", got)
	}
}

// Una sesión borrada de opencode no tiene a quién preguntar: sus llamadas salen sin
// carpeta, y no se pregunta más.
func TestOpencodeSessionGone(t *testing.T) {
	o := newOneSession(t)
	lines := append(o.compaction(spend{input: 7}), o.call(some))
	delete(o.oc.sessions, "s")
	o.receive(lines...)
	if got := o.passes(3); len(got) != 1 || got[0].Context != (event.Context{}) || o.last.Waiting != 0 {
		t.Fatalf("uses = %+v, report = %+v", got, o.last)
	}
	asked := o.oc.asked
	if o.passes(2); o.oc.asked != asked {
		t.Error("keeps asking")
	}
	// Y una que ya se conocía, sin su línea base.
	o = newOneSession(t)
	o.exec("DELETE FROM settings")
	o.s.active = true
	o.receive(o.call(some))
	o.passes(2)
	delete(o.oc.sessions, "s")
	o.passes(2)
	asked = o.oc.asked
	if o.passes(2); o.oc.asked != asked {
		t.Error("keeps asking for the baseline")
	}
}

// Con state.db perdido y el diario entero, los usos ya apuntados salen otra vez igual. Una
// llamada que se descartó por llegar tarde puede contarse otra vez: que ya iba en una
// compactación solo lo decía state.db.
func TestOpencodeWithoutItsDatabase(t *testing.T) {
	t.Run("with a model", func(t *testing.T) { withoutItsDatabase(t, newOneSession(t), 0) })
	t.Run("without choosing one", func(t *testing.T) { withoutItsDatabase(t, newOneSession(t).noModel(), 0) })
	// Antes de la compactación no hay de quién tomar el modelo: se vuelve a restar. Para eso
	// hace falta la hora de activación; sin ella, sería la línea base.
	t.Run("without a call before", func(t *testing.T) { withoutItsDatabase(t, newOneSession(t).noModel(), time.Second) })
}

func withoutItsDatabase(t *testing.T, o *oneSession, callAfter time.Duration) {
	compaction := o.compaction(spend{input: 7})
	o.now = o.now.Add(callAfter)
	o.receive(append(compaction, o.call(some))...)
	before := o.passes(3)
	for _, table := range []string{"cursors", "session_totals", "session_calls", "session_folders", "waiting_calls", "settings"} {
		o.exec("DELETE FROM " + table)
	}
	if callAfter > 0 {
		o.activate(noon)
	}
	o.restart()
	after := o.passes(4)
	byID := func(x, y event.UsageEvent) int { return strings.Compare(x.EventID, y.EventID) }
	slices.SortFunc(before, byID)
	slices.SortFunc(after, byID)
	if len(after) != 2 || !reflect.DeepEqual(after, before) {
		t.Fatalf("got  %+v\nwant %+v", after, before)
	}
	o.receive(o.compaction(spend{input: 5})...)
	if got := o.passes(3); len(got) != 1 || got[0].Tokens.Input != 5 {
		t.Fatalf("the next compaction = %+v", got)
	}
}

// noModel es una sesión en la que la persona no ha elegido modelo: responde el de su
// configuración, y su servicio no lo dice.
func (o *oneSession) noModel() *oneSession {
	o.s.provider, o.s.model, o.s.variant = "", "", ""
	return o
}

// Sin modelo en la sesión, el de la última llamada contada. Sin ninguna llamada no se puede
// enviar, y entonces no consta como contada: su gasto sale en la siguiente.
func TestOpencodeWithoutChoosingAModel(t *testing.T) {
	o := newOneSession(t).noModel()
	o.receive(o.compaction(spend{input: 7, cost: 3})...)
	if got := o.passes(4); len(got) != 0 || len(o.last.Malformed) != 0 || o.last.Waiting != 0 || one[int](o.harness, "SELECT COUNT(*) FROM session_calls") != 0 {
		t.Fatalf("uses = %+v, report = %+v", got, o.last)
	}
	asked := o.oc.asked
	if o.passes(2); o.oc.asked != asked {
		t.Fatal("keeps asking")
	}
	other := o.call(some)
	other.Attrs["gen_ai.request.model"] = "otro"
	o.receive(other)
	o.passes(1)
	o.receive(append([]journal.Line{o.call(some)}, o.compaction(spend{input: 5})...)...)
	o.passes(2) // pregunta
	o.now = o.now.Add(time.Second)
	afterwards := o.call(some)
	afterwards.Attrs["gen_ai.request.model"] = "de después"
	o.receive(afterwards)
	o.passes(2)
	got := compactions(o.uses)
	if len(got) != 1 || spendOf(got[0]) != (spend{input: 12, cost: 3}) || got[0].Provider.Raw != "mock" || got[0].Model.Raw != "m" || got[0].Effort != nil {
		t.Fatalf("compactions = %+v", got)
	}
	// Y al volver a traducirla sale igual.
	o.resync(opencodeKind, noon.AddDate(0, 0, -1))
	if again := compactions(o.passes(1)); !reflect.DeepEqual(again, got) {
		t.Fatalf("got  %+v\nwant %+v", again, got)
	}
}

// Una sesión que se mueve a otra carpeta: lo de después sale con la nueva, preguntando solo
// cuando hay una llamada, y lo de antes con la suya.
func TestOpencodeMoves(t *testing.T) {
	o := newOneSession(t)
	paths := func(uses []event.UsageEvent) (out []string) {
		for _, e := range uses {
			out = append(out, value(e.Context.Path))
		}
		return out
	}
	expect := func(got []event.UsageEvent, want ...string) {
		t.Helper()
		if !slices.Equal(paths(got), want) {
			t.Fatalf("folders = %v, want %v", paths(got), want)
		}
	}
	o.receive(o.call(some))
	expect(o.passes(2), "~/s")

	before := o.call(some) // acabó antes de moverse, y llega después
	o.now = o.now.Add(10 * time.Second)
	o.s.folder = "/home/ana/tarea"
	o.receive(moveSpan(o.now))
	gets := o.oc.gets
	if o.passes(2); o.oc.gets != gets {
		t.Fatal("asks without a call")
	}
	o.receive(before, o.call(some))
	expect(o.passes(2), "~/s", "~/tarea")
	o.receive(o.call(some))
	if expect(o.passes(1), "~/tarea"); o.oc.gets != gets+1 {
		t.Fatalf("asked %d times", o.oc.gets-gets)
	}

	// Se mueve con una respuesta en marcha: no cambia de carpeta hasta que acaba ese paso, y
	// lo que conteste el servicio mientras tanto es la de antes.
	o.oc.add("t", "").active = true
	first := attemptSpan("t", "e1", o.now, some, nil)
	o.now = o.now.Add(5 * time.Second)
	second := attemptSpan("t", "e2", o.now.Add(3*time.Minute), some, nil)
	second.Start = o.now
	o.now = o.now.Add(5 * time.Second)
	o.receive(first, moveSpan(o.now))
	expect(o.passes(2), "~/t")
	o.now = second.End
	o.oc.sessions["t"].folder = "/home/ana/otra"
	third := attemptSpan("t", "e3", o.now.Add(10*time.Second), some, nil)
	o.receive(second, third)
	expect(o.passes(2), "~/t", "~/otra")

	// Con el servicio parado, a las 24 h salen con la de antes.
	o.oc.stopped = true
	o.now = o.now.Add(time.Minute)
	o.receive(moveSpan(o.now))
	o.now = o.now.Add(time.Minute)
	o.receive(o.call(some))
	expect(o.passes(2))
	expect(o.after(maxWait), "~/tarea")
	// El movimiento no se olvida aunque pasen días: la siguiente llamada vuelve a preguntar.
	o.oc.stopped, o.s.folder = false, "/home/ana/ultima"
	o.now = o.now.Add(3 * maxWait)
	o.receive(o.call(some))
	expect(o.passes(2), "~/ultima")
}

// El reloj del equipo retrocede con una sesión abierta: una llamada ya contada parece
// posterior a la pregunta. No se resta hasta que el reloj la pasa.
func TestOpencodeClockGoesBack(t *testing.T) {
	o := newOneSession(t)
	o.receive(o.call(some))
	o.passes(2)
	o.receive(o.call(spend{input: 1000}))
	o.passes(1)
	o.now = o.now.Add(-3 * time.Minute)
	o.receive(append(o.compaction(spend{input: 7}), o.call(spend{input: 1}))...)
	for range 12 {
		o.after(35 * time.Second)
	}
	if got := compactions(o.uses); len(got) != 1 || got[0].Tokens.Input != 7 || o.s.total.minus(bySession(o.uses)["s"]) != (spend{}) || o.last.Waiting != 0 {
		t.Fatalf("uses = %+v, report = %+v", o.uses, o.last)
	}
}

// Un total que puede llevar una llamada a medias no sirve para restar: la compactación
// espera a otro.
func TestOpencodeTotalsThatDoNotCount(t *testing.T) {
	for name, tc := range map[string]struct{ spoil, mend func(o *oneSession) }{
		"it was answering": {
			func(o *oneSession) { o.s.busy = o.now.Add(time.Second) }, // y no salía como activa
			func(o *oneSession) { o.s.busy = time.Time{} },
		},
		"cannot tell whether it started": {
			func(o *oneSession) { o.oc.failAt = o.oc.actives + 2 },
			func(*oneSession) {},
		},
	} {
		t.Run(name, func(t *testing.T) {
			o := newOneSession(t)
			o.receive(append(o.compaction(spend{input: 7}), o.call(some))...)
			o.passes(1)
			tc.spoil(o)
			o.s.total = o.s.total.plus(spend{input: 3}) // de una llamada que no ha acabado
			o.passes(1)
			tc.mend(o)
			o.now = o.now.Add(time.Second)
			o.receive(attemptSpan("s", o.span(), o.now, spend{input: 3}, nil))
			o.passes(3)
			if got := compactions(o.uses); len(got) != 1 || got[0].Tokens.Input != 7 {
				t.Fatalf("compactions = %+v", got)
			}
		})
	}
}

// Una llamada entera mientras Forge pregunta: la sesión no sale respondiendo ni antes ni
// después, y solo la hora en que acabó dice que el total ya la lleva y su span no ha
// llegado.
func TestOpencodeWholeCallWhileAsking(t *testing.T) {
	for _, late := range []time.Duration{5 * time.Second, settleAfter + 10*time.Second} { // antes y después de la resta
		t.Run(late.String(), func(t *testing.T) {
			o := newOneSession(t)
			o.receive(append(o.compaction(spend{input: 7}), o.call(some))...)
			o.passes(1)
			var span journal.Line
			o.oc.race = func() {
				o.now = o.now.Add(10 * time.Millisecond)
				span = o.call(spend{input: 3})
			}
			o.passes(1)
			o.after(late)
			o.receive(span)
			o.passes(4)
			if got := compactions(o.uses); len(got) != 1 || got[0].Tokens.Input != 7 {
				t.Fatalf("compactions = %+v", got)
			}
			if rest := o.s.total.minus(bySession(o.uses)["s"]); rest != (spend{}) || o.last.Waiting != 0 {
				t.Fatalf("%+v without counting, report = %+v", rest, o.last)
			}
		})
	}
}

// Una respuesta que espera a que se reste vale: no se pregunta otra vez por su sesión.
func TestOpencodeDoesNotAskTwice(t *testing.T) {
	o := newOneSession(t)
	o.receive(append(o.compaction(spend{input: 7}), o.call(some))...)
	o.passes(1)
	for range 4 {
		o.after(5 * time.Second)
	}
	if o.oc.gets != 1 || o.last.Waiting != 2 {
		t.Fatalf("asked %d times, report = %+v", o.oc.gets, o.last)
	}
}

// Preguntar tiene un tope por pasada: lo que falte, en la siguiente.
func TestOpencodeAskBudget(t *testing.T) {
	defer func(d time.Duration) { askBudget = d }(askBudget)
	askBudget = 50 * time.Millisecond
	o := newOneSession(t)
	o.oc.add("a", "").hung = true // se pregunta antes por ella
	o.receive(attemptSpan("a", "aa", o.now, some, nil), o.call(some))
	if got := o.passes(2); len(got) != 0 || o.oc.gets != 1 {
		t.Fatalf("uses = %+v, asked %d times", got, o.oc.gets)
	}
	o.oc.sessions["a"].hung = false
	if got := o.passes(1); len(got) != 2 {
		t.Fatalf("uses = %+v", got)
	}
}

// noBinary es un equipo en el que no se encuentra opencode.
type noBinary struct{ sessionAPI }

func (noBinary) Running(context.Context) (opencode.Conn, bool, error) {
	return opencode.Conn{}, false, opencode.ErrNoBinary
}

// Sin el binario se espera como con el servicio parado, pero se dice, y solo con algo
// pendiente.
func TestOpencodeWithoutItsBinary(t *testing.T) {
	o := newOneSession(t)
	tr := &opencodeTranslator{api: noBinary{}, now: o.oc.clock}
	env := Env{DB: o.db}
	if err := tr.Import(context.Background(), env); err != nil {
		t.Errorf("with nothing to ask: %v", err)
	}
	o.receive(o.call(some))
	o.passes(1)
	if err := tr.Import(context.Background(), env); !errors.Is(err, opencode.ErrNoBinary) {
		t.Errorf("Import = %v", err)
	}
}

// El cursor recuerda los spans sin pareja y los movimientos un día, no para siempre.
func TestOpencodeForgetsSpans(t *testing.T) {
	tr := &opencodeTranslator{}
	see := func(l journal.Line, at time.Time) { l.At = at; tr.Observe(l) }
	see(compileSpan("s", "aa", noon), noon)
	see(compactionSpan("SessionCompaction.compact", "s", "bb", noon), noon)
	if len(tr.Compiled) != 1 || len(tr.Idle) != 1 {
		t.Fatalf("remembers %+v", tr)
	}
	for _, at := range []time.Time{noon.Add(time.Minute), noon} { // y llegan en cualquier orden
		see(moveSpan(at), at)
	}
	see(compileSpan("s", "cc", noon), noon.Add(maxWait+time.Second))
	if len(tr.Compiled) != 1 || len(tr.Idle) != 0 || len(tr.Moves) != 2 {
		t.Fatalf("remembers %+v", tr)
	}
	// El último movimiento, siempre: la próxima llamada puede tardar días.
	see(compileSpan("s", "dd", noon), noon.Add(3*maxWait))
	if len(tr.Moves) != 1 || !tr.Moves[0].Equal(noon.Add(time.Minute)) {
		t.Fatalf("remembers %+v", tr.Moves)
	}
}

func TestSpendRounds(t *testing.T) {
	sum := spend{}
	for range 10 {
		sum = sum.plus(spend{cost: 0.1})
	}
	if sum.cost == 1 {
		t.Skip("exact here")
	}
	if rest := (spend{cost: 1}).minus(sum); math.Signbit(rest.cost) || rest != (spend{}) {
		t.Errorf("rest = %v", rest)
	}
}
