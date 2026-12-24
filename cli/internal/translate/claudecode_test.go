package translate

import (
	"maps"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// cases son los casos de una herramienta que hay en los fixtures.
func cases(t *testing.T, source string) []string {
	t.Helper()
	dirs, err := filepath.Glob(filepath.Join(fixtureDir(), source, "*"))
	must(t, err)
	if len(dirs) < 8 {
		t.Fatalf("only %d cases of %s", len(dirs), source)
	}
	for i, d := range dirs {
		dirs[i] = filepath.Base(d)
	}
	return dirs
}

// takeAway quita de want lo que está en got y devuelve lo que sobra de cada lado.
func takeAway(want []served, got []event.UsageEvent) (missing []served, extra []event.UsageEvent) {
	missing = slices.Clone(want)
	for _, e := range got {
		s := spent(e)
		i := slices.IndexFunc(missing, func(w served) bool {
			return w.Total == s.Total && w.Read == s.Read && w.Write == s.Write && w.Out == s.Out && w.Model == s.Model
		})
		if i < 0 {
			extra = append(extra, e)
			continue
		}
		missing = slices.Delete(missing, i, i+1)
	}
	return missing, extra
}

// Cada llamada que sirvió el modelo es un uso, con sus tokens y su carpeta, en todos los
// casos. Solo puede faltar, o traer la salida estimada, la que se cortó a mitad.
func TestClaudeCountsEveryCall(t *testing.T) {
	for _, name := range cases(t, claudeKind) {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			h.replay(fixture(t, claudeKind, name))
			r := h.pass(claudeCode)[0]
			uses := h.send()
			missing, extra := takeAway(servedCalls(t, claudeKind, name), uses)
			for _, e := range extra {
				if !e.Estimated {
					t.Errorf("not served: %+v", spent(e))
				}
			}
			if cut := len(missing) - len(extra); cut != 0 && (name != "cancel" && !strings.HasPrefix(name, "cancel-") || cut < 0) {
				t.Errorf("missing %+v", missing)
			}
			for _, e := range uses {
				if e.Tokens.CacheWrite1H != 20 || e.Tokens.Reasoning != 0 || !strings.HasPrefix(value(e.Context.Path), "~/proyecto") || *e.ContextLimit != 1_000_000 {
					t.Errorf("use = %+v", e)
				}
			}
			if r.Calls != len(uses) || r.Queued != len(uses) || r.Waiting != 0 || len(r.Malformed)+len(r.Unknown) != 0 {
				t.Errorf("report = %+v", r)
			}
			// Reanudar empieza la cuenta de nuevo, y /clear la sigue en otra sesión: no falta nada.
			h.now = h.now.Add(time.Hour)
			h.receive(claudeEvent("otra", 0, h.now))
			if r := h.pass(claudeCode)[0]; r.Missing != 0 {
				t.Errorf("missing signals = %d", r.Missing)
			}
			if r.LastCall.IsZero() || r.LastWork.IsZero() || r.LastSignal.Before(r.LastWork) {
				t.Errorf("last signal %s, work %s, call %s", r.LastSignal, r.LastWork, r.LastCall)
			}
		})
	}
}

// claudeEvent es un evento sin uso, con su número.
func claudeEvent(session string, n int, at time.Time) journal.Line {
	return journal.Line{Kind: journal.Event, Source: claudeKind, Origin: journal.Port, Name: "user_prompt", Start: at, Attrs: map[string]any{
		"session.id": session, "event.sequence": number(itoa(n)), "event.timestamp": at.Format(time.RFC3339Nano),
	}}
}

func TestClaudeFolders(t *testing.T) {
	paths := func(name string) map[string]int {
		h := newHarness(t)
		h.replay(fixture(t, claudeKind, name))
		h.pass(claudeCode)
		out := map[string]int{}
		for _, e := range h.send() {
			p := value(e.Context.Path)
			if i := strings.LastIndex(p, "/agent-"); i >= 0 { // cada worktree tiene el nombre de su agente
				p = p[:i]
			}
			out[e.Initiator.Value.(string)+" "+p]++
		}
		return out
	}
	for name, want := range map[string]map[string]int{
		"subagent": {"agent ~/proyecto": 3, "subagent ~/proyecto": 2},
		// El subagente trabaja en su propio worktree, a la vez que quien lo lanza.
		"worktree":       {"agent ~/proyecto": 3, "subagent ~/proyecto/.claude/worktrees": 2},
		"compact-manual": {"agent ~/proyecto": 4, "compaction ~/proyecto": 1},
	} {
		if got := paths(name); !maps.Equal(got, want) {
			t.Errorf("%s: %v, want %v", name, got, want)
		}
	}
	// Tras cambiar de carpeta, la nueva.
	if got := paths("cwd"); got["agent ~/proyecto"] == 0 || got["agent ~/proyecto/sub"] == 0 {
		t.Errorf("cwd: %v", got)
	}
}

// claudeCall es una llamada escrita a mano.
func claudeCall(session, request string, at time.Time, extra map[string]any) journal.Line {
	l := journal.Line{Kind: journal.Call, Source: claudeKind, Origin: journal.Port, Name: "api_request", Start: at,
		Res: map[string]any{"service.name": "claude-code", "service.version": "2.1.345"},
		Attrs: map[string]any{
			"session.id": session, "request_id": request, "event.timestamp": at.Format(time.RFC3339Nano), "model": "claude-haiku-5-5",
			"input_tokens": number("600"), "output_tokens": number("11"), "cache_read_tokens": number("300"),
			"cache_creation_5m_tokens": number("30"), "cache_creation_1h_tokens": number("20"), "speed": "normal",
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

func TestClaudeEquivalences(t *testing.T) {
	limit, ms := 200_000, 1500
	version := "2.1.345"
	c, reason := (&claudeTranslator{}).Call(claudeCall("s", "r", noon, map[string]any{
		"effort": "high", "context_window_size": number("200000"), "duration_ms": number("1500"), "cost_usd": number("0.5"),
	}))
	if reason != "" {
		t.Fatal(reason)
	}
	id, err := event.ID("claude_code", "s", "r")
	must(t, err)
	want := event.UsageEvent{
		EventID: id, OccurredAt: noon, Tool: event.Tool{Kind: "claude_code", Version: &version},
		Session: event.Session{ExternalID: "s"}, Provider: event.Provider{Raw: "anthropic"}, Model: event.Model{Raw: "claude-haiku-5-5"},
		Tokens: event.Tokens{Input: 600, Output: 11, CacheRead: 300, CacheWrite5M: 30, CacheWrite1H: 20},
		Speed:  "standard", Initiator: event.NewInitiator("agent"), Effort: event.NewEffort("high"), ContextLimit: &limit, DurationMs: &ms,
	}
	if !reflect.DeepEqual(c.Event, want) {
		t.Fatalf("got  %+v\nwant %+v", c.Event, want)
	}

	for name, tc := range map[string]struct {
		attrs map[string]any
		check func(event.UsageEvent) bool
	}{
		"fast mode":          {map[string]any{"speed": "fast"}, func(e event.UsageEvent) bool { return e.Speed == "fast" }},
		"no speed":           {map[string]any{"speed": nil}, func(e event.UsageEvent) bool { return e.Speed == "standard" }},
		"unknown effort":     {map[string]any{"effort": "xhigh"}, func(e event.UsageEvent) bool { return e.Effort == nil }},
		"subagent":           {map[string]any{"agent_id": "a"}, func(e event.UsageEvent) bool { return e.Initiator.Value == "subagent" }},
		"compaction":         {map[string]any{"query_source": "compact", "agent_id": "a"}, func(e event.UsageEvent) bool { return e.Initiator.Value == "compaction" }},
		"title":              {map[string]any{"query_source": "generate_session_title"}, func(e event.UsageEvent) bool { return e.Initiator.Value == "agent" }},
		"cut half way":       {map[string]any{"request_status": "cancelled"}, func(e event.UsageEvent) bool { return e.Estimated }},
		"numbers as text":    {map[string]any{"input_tokens": "600"}, func(e event.UsageEvent) bool { return e.Tokens.Input == 600 }},
		"numbers with point": {map[string]any{"input_tokens": number("6e2")}, func(e event.UsageEvent) bool { return e.Tokens.Input == 600 }},
	} {
		if c, reason := (&claudeTranslator{}).Call(claudeCall("s", "r", noon, tc.attrs)); reason != "" || !tc.check(c.Event) {
			t.Errorf("%s: %s %+v", name, reason, c)
		}
	}
}

func TestClaudeMalformed(t *testing.T) {
	for name, tc := range map[string]struct {
		attrs map[string]any
		want  string
	}{
		"no session":      {map[string]any{"session.id": nil}, "missing_key"},
		"no request":      {map[string]any{"request_id": nil}, "missing_key"},
		"bad key":         {map[string]any{"request_id": "a\x1fb"}, "missing_key"},
		"no time":         {map[string]any{"event.timestamp": nil}, "missing_time"},
		"no input":        {map[string]any{"input_tokens": nil}, "missing_tokens"},
		"no output":       {map[string]any{"output_tokens": nil}, "missing_tokens"},
		"negative tokens": {map[string]any{"cache_read_tokens": number("-1")}, "negative_tokens"},
		"future":          {map[string]any{"event.timestamp": "2026-12-24T13:30:00Z"}, "occurred_in_future"},
		"no model":        {map[string]any{"model": nil}, "contract_invalid"},
	} {
		h := newHarness(t)
		h.receive(claudeFolder("SessionStart", "s", "", "/home/ana/a", noon), claudeCall("s", "r", noon, tc.attrs), claudeCall("s", "good", noon, nil))
		r := h.pass(claudeCode)[0]
		if !maps.Equal(r.Malformed, map[string]int{tc.want: 1}) || r.Queued != 1 {
			t.Errorf("%s: %+v", name, r)
		}
	}
}

func claudeFolder(hook, session, agent, path string, at time.Time) journal.Line {
	attrs := map[string]any{"session": session, "cwd": path}
	if agent != "" {
		attrs["agent"] = agent
	}
	return journal.Line{Kind: journal.Folder, Source: claudeKind, Origin: journal.Port, Name: hook, Start: at, Attrs: attrs}
}

func TestClaudeLocate(t *testing.T) {
	at := func(m int) time.Time { return noon.Add(time.Duration(m) * time.Minute) }
	session := []Folder{{At: at(0), Path: "/a"}, {At: at(10), Path: "/b"}}
	withAgent := []Folder{{At: at(0), Path: "/a"}, {Agent: "x", At: at(4), Path: "/wt"}, {At: at(10), Path: "/b"}}
	for name, tc := range map[string]struct {
		folders []Folder
		agent   string
		at, now int
		want    string
	}{
		"the last one before the call":     {session, "", 5, 5, "/a"},
		"after changing folder":            {session, "", 11, 11, "/b"},
		"at the very moment of the change": {session, "", 10, 10, "/b"},
		"before any of them":               {session, "", -1, 0, "/a"},
		"a subagent in its worktree":       {withAgent, "x", 11, 11, "/wt"},
		"its parent, meanwhile":            {withAgent, "", 5, 5, "/a"},
		"a subagent without its own":       {withAgent, "y", 5, 5, "/a"},
		"nothing yet":                      {nil, "", 0, 24*60 - 1, "wait"},
		"nothing in a day":                 {nil, "", 0, 24 * 60, ""},
	} {
		c := Call{Event: event.UsageEvent{OccurredAt: at(tc.at)}, Agent: tc.agent, SeenAt: at(0)}
		a := (&claudeTranslator{}).Locate(c, tc.folders, at(tc.now))
		if got := a.Folder.Path; (tc.want == "wait") != (a.Do == Wait) || a.Do == Send && got != tc.want {
			t.Errorf("%s: %+v, want %q", name, a, tc.want)
		}
	}
}
