package translate

import (
	"maps"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// Cada llamada que sirvió el modelo es un uso, con sus tokens y su carpeta: también las
// de compactación, las de un subagente y la del título. Solo falta la que se cortó.
func TestCodexCountsEveryCall(t *testing.T) {
	for _, name := range cases(t, codexKind) {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			h.replay(fixture(t, codexKind, name))
			r := h.pass(codex)[0]
			uses := h.send()
			missing, extra := takeAway(servedCalls(t, codexKind, name), uses)
			if len(extra) != 0 || len(missing) > 0 && name != "cancel" || len(missing) > 1 {
				t.Errorf("missing %+v, not served %+v", missing, extra)
			}
			for _, e := range uses {
				if !strings.HasPrefix(value(e.Context.Path), "~/proyecto") || e.Initiator != nil || e.Provider.Raw != "openai" || e.Tokens.Reasoning != 0 {
					t.Errorf("use = %+v", e)
				}
			}
			if r.Calls != len(uses) || r.Waiting != 0 || len(r.Malformed)+len(r.Unknown)+r.Missing != 0 || len(uses) > 0 && r.LastWork.IsZero() {
				t.Errorf("report = %+v", r)
			}
		})
	}
}

// Dos sesiones a la vez en carpetas distintas: cada llamada, con la de la suya.
func TestCodexSessionsAtTheSameTime(t *testing.T) {
	h := newHarness(t)
	h.replay(fixture(t, codexKind, "two-sessions"))
	h.pass(codex)
	got := map[string]map[string]int{}
	for _, e := range h.send() {
		s := e.Session.ExternalID
		if got[s] == nil {
			got[s] = map[string]int{}
		}
		got[s][value(e.Context.Path)]++
	}
	var paths []map[string]int
	for _, p := range got {
		paths = append(paths, p)
	}
	want := []map[string]int{{"~/proyecto": 4}, {"~/proyecto/sub": 4}}
	if !reflect.DeepEqual(paths, want) && !reflect.DeepEqual([]map[string]int{paths[1], paths[0]}, want) {
		t.Fatalf("folders = %v", got)
	}
}

// Un subagente comparte la traza de quien lo lanza y trabaja a la vez. Aquí se le pone
// otra carpeta, para ver que ninguna llamada toma la del otro.
func TestCodexSubagentAtTheSameTime(t *testing.T) {
	lines := fixture(t, codexKind, "subagent")
	conversation := map[string]string{} // por turno
	calls := map[string]int{}
	for _, l := range lines {
		if l.Name == "codex.sampling" {
			conversation[text(l.Attrs, "turn.id")] = text(l.Attrs, "conversation.id")
		}
		if l.Kind == journal.Call {
			calls[text(l.Attrs, "conversation.id")]++
		}
	}
	traces := map[string]bool{}
	for _, l := range lines {
		if l.Kind == journal.Work {
			l.Attrs["cwd"] = "/home/ana/" + conversation[text(l.Attrs, "turn_id")]
			traces[l.Trace] = true
		}
	}
	if len(calls) != 2 || len(traces) != 1 {
		t.Fatalf("%d conversations in %d traces: the case proves nothing", len(calls), len(traces))
	}
	h := newHarness(t)
	h.replay(lines)
	h.pass(codex)
	got := map[string]int{}
	for _, e := range h.send() {
		if value(e.Context.Path) != "~/"+e.Session.ExternalID {
			t.Errorf("a call of %s in %s", e.Session.ExternalID, value(e.Context.Path))
		}
		got[e.Session.ExternalID]++
	}
	if !maps.Equal(got, calls) {
		t.Errorf("calls = %v, want %v", got, calls)
	}
}

// El span que da la carpeta no sale hasta que acaba la herramienta: mientras tanto la
// llamada espera, por muchas pasadas que sean.
func TestCodexWaitsForASlowTool(t *testing.T) {
	lines := fixture(t, codexKind, "tool")
	call := slices.IndexFunc(lines, func(l journal.Line) bool { return l.Kind == journal.Call })
	span := slices.IndexFunc(lines, func(l journal.Line) bool { return l.Kind == journal.Work })
	first, rest := slices.Clone(lines[:0]), slices.Clone(lines[:0])
	first = append(first, lines[call])
	for i, l := range lines {
		if i != call && i != span {
			rest = append(rest, l)
		}
	}
	h := newHarness(t)
	h.replay(first)
	for range 3 {
		if r := h.pass(codex)[0]; r.Waiting != 1 || len(h.send()) != 0 {
			t.Fatalf("report = %+v", r)
		}
		h.now = h.now.Add(time.Minute)
	}
	h.replay(rest)
	h.pass(codex)
	h.send() // las demás
	if n := h.pass(codex)[0].Waiting; n != 1 {
		t.Fatalf("%d waiting without the span", n)
	}
	h.replay([]journal.Line{lines[span]})
	h.now = h.now.Add(time.Hour)
	r := h.pass(codex)[0]
	uses := h.send()
	if r.Waiting != 0 || len(uses) != 1 || value(uses[0].Context.Path) != "~/proyecto" {
		t.Fatalf("report %+v, uses %+v", r, uses)
	}
}

func codexCall(conversation string, at time.Time, extra map[string]any) journal.Line {
	l := journal.Line{Kind: journal.Call, Source: codexKind, Origin: journal.Port, Name: "response.completed", Start: at,
		Res: map[string]any{"service.name": "codex_exec"},
		Attrs: map[string]any{
			"conversation.id": conversation, "event.timestamp": at.Format("2006-01-02T15:04:05.000Z"), "app.version": "0.169.0", "model": "gpt-5.4",
			"input_token_count": "1040", "output_token_count": "50", "cached_token_count": number("340"), "cache_write_token_count": number("90"),
			"model_reasoning_effort": "medium",
		}}
	for k, v := range extra {
		if v == nil {
			delete(l.Attrs, k)
			continue
		}
		l.Attrs[k] = v
	}
	return l
}

func codexSpan(name, conversation, turn, cwd string, start, end time.Time) journal.Line {
	l := journal.Line{Kind: journal.Event, Source: codexKind, Origin: journal.Port, Name: name, Start: start, End: end, Trace: "aa",
		Attrs: map[string]any{"conversation.id": conversation, "turn.id": turn}}
	if name == "run_sampling_request" {
		l.Kind, l.Attrs = journal.Work, map[string]any{"turn_id": turn, "cwd": cwd}
	}
	return l
}

func TestCodexEquivalences(t *testing.T) {
	version := "0.169.0"
	c, reason := (&codexTranslator{}).Call(codexCall("c", noon, nil))
	if reason != "" {
		t.Fatal(reason)
	}
	id, err := event.ID("codex", "c", "2026-12-24T12:00:00.000Z", "1040", "50")
	must(t, err)
	want := event.UsageEvent{
		EventID: id, OccurredAt: noon, Tool: event.Tool{Kind: "codex", Version: &version}, Session: event.Session{ExternalID: "c"},
		Provider: event.Provider{Raw: "openai"}, Model: event.Model{Raw: "gpt-5.4"},
		// Su entrada incluye la caché leída y la escrita.
		Tokens: event.Tokens{Input: 610, Output: 50, CacheRead: 340, CacheWrite5M: 90}, Speed: "standard", Effort: event.NewEffort("medium"),
	}
	if !reflect.DeepEqual(c.Event, want) {
		t.Fatalf("got  %+v\nwant %+v", c.Event, want)
	}
	// En VS Code lo paga Copilot (D213).
	l := codexCall("c", noon, nil)
	l.Res["service.namespace"] = "vscode.agent-host"
	if c, _ := (&codexTranslator{}).Call(l); c.Event.Provider.Raw != "github-copilot" {
		t.Errorf("provider in VS Code = %s", c.Event.Provider.Raw)
	}
	for name, tc := range map[string]struct {
		attrs map[string]any
		want  string
	}{
		"no conversation":       {map[string]any{"conversation.id": nil}, "missing_key"},
		"no time":               {map[string]any{"event.timestamp": "ayer"}, "missing_time"},
		"renamed tokens":        {map[string]any{"input_token_count": nil}, "missing_tokens"},
		"more cache than input": {map[string]any{"cached_token_count": number("1000")}, "cache_exceeds_input"},
		"all of it from cache":  {map[string]any{"cached_token_count": number("950")}, ""},
	} {
		if _, reason := (&codexTranslator{}).Call(codexCall("c", noon, tc.attrs)); reason != tc.want {
			t.Errorf("%s: %q, want %q", name, reason, tc.want)
		}
	}
}

func TestCodexLocate(t *testing.T) {
	at := func(s int) time.Time { return noon.Add(time.Duration(s) * time.Second) }
	first := Folder{At: at(0), Until: at(10), Path: "/a"}
	compaction := Folder{At: at(12), Until: at(14)}
	second := Folder{At: at(15), Until: at(60), Path: "/b"}
	all := []Folder{first, compaction, second}
	for name, tc := range map[string]struct {
		folders []Folder
		at      time.Time
		expired bool
		want    string
	}{
		"inside its span":               {all, at(20), false, "/b"},
		"at its end":                    {all, at(10), false, "/a"},
		"the log has less precision":    {[]Folder{first, {At: at(15).Add(400 * time.Microsecond), Until: at(60), Path: "/b"}}, at(15), false, "/b"},
		"inside a compaction":           {all, at(13), false, "/a"},
		"a compaction and nothing else": {[]Folder{compaction}, at(13), false, "wait"},
		"its span has not arrived":      {[]Folder{first}, at(20), false, "wait"},
		"and never will":                {[]Folder{first}, at(20), true, "/a"},
		"nothing at all":                {nil, at(20), true, ""},
	} {
		c := Call{Event: event.UsageEvent{OccurredAt: tc.at}, SeenAt: noon}
		now := noon.Add(maxWait - time.Second)
		if tc.expired {
			now = noon.Add(maxWait)
		}
		a := (&codexTranslator{}).Locate(c, tc.folders, now)
		if (tc.want == "wait") != (a.Do == Wait) || a.Do == Send && a.Folder.Path != tc.want {
			t.Errorf("%s: %+v, want %q", name, a, tc.want)
		}
	}
}

// Los spans que dan la carpeta y la conversación pueden llegar en cualquier orden y en
// pasadas distintas.
func TestCodexJoinsSpansInAnyOrder(t *testing.T) {
	call := codexCall("c", noon.Add(-time.Minute), nil)
	folder := codexSpan("run_sampling_request", "", "t", "/home/ana/a", noon.Add(-2*time.Minute), noon)
	sampling := codexSpan("codex.sampling", "c", "t", "", noon.Add(-2*time.Minute), noon)
	for _, order := range [][]journal.Line{{call, folder, sampling}, {sampling, folder, call}, {folder, sampling, call}, {sampling, call, folder}} {
		h := newHarness(t)
		for _, l := range order {
			h.receive(l)
			h.pass(codex)
			h.restart()
		}
		uses := h.send()
		if len(uses) != 1 || value(uses[0].Context.Path) != "~/a" {
			t.Errorf("%s first: %+v", order[0].Name, uses)
		}
	}
}

func TestCodexForgetsOldTurns(t *testing.T) {
	var tr codexTranslator
	see := func(l journal.Line, at time.Time) {
		l.At = at
		tr.Observe(l)
	}
	see(codexSpan("codex.sampling", "c", "t1", "", noon, noon), noon)
	see(codexSpan("run_sampling_request", "", "t2", "/a", noon, noon), noon)
	if len(tr.Turns) != 1 || len(tr.Loose) != 1 {
		t.Fatalf("state = %+v", tr)
	}
	see(codexSpan("codex.sampling", "c", "t3", "", noon, noon), noon.Add(maxWait+time.Minute))
	if len(tr.Turns) != 1 || len(tr.Loose) != 0 {
		t.Fatalf("a day later = %+v", tr)
	}
}
