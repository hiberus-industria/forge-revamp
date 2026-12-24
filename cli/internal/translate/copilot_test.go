package translate

import (
	"encoding/json"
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
	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// Cada llamada que sirvió el modelo es un uso, con sus tokens y su carpeta: también las de
// compactación y las de un subagente, y las de uno lanzado por otro. Las que fallaron o se
// cortaron no traen tokens, y no están mal formadas.
func TestCopilotCountsEveryCall(t *testing.T) {
	origins := map[string]int{}
	for _, name := range cases(t, copilotSource) {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			h.replay(fixture(t, copilotSource, name))
			i, kind := 0, copilotCLIKind
			if name == "port-like-vscode" {
				i, kind = 1, copilotVSCodeKind
			}
			reports := h.pass(copilot)
			uses := h.send()
			late := reports[i].Waiting // sin un aviso detrás
			if want := map[bool]int{true: 1}[name == "compact-manual"]; late != want {
				t.Errorf("%d waiting, want %d", late, want)
			}
			h.now = h.now.Add(maxWait)
			h.pass(copilot)
			uses = append(uses, h.send()...)

			missing, extra := takeAway(servedCalls(t, copilotSource, name), uses)
			if len(extra) != 0 || len(missing) > 0 && name != "cancel" || len(missing) > 2 {
				t.Errorf("missing %+v, not served %+v", missing, extra)
			}
			credited := strings.HasPrefix(name, "port") || name == "credits"
			for _, e := range uses {
				if e.Tool.Kind != kind || !strings.HasPrefix(value(e.Tool.Version), "1.0.") || value(e.Context.Path) != "~/proyecto" || e.Initiator == nil || e.DurationMs == nil {
					t.Errorf("use = %+v", e)
				}
				// Con una clave propia, menos en el caso que imita lo que contesta GitHub.
				if want := map[bool]string{true: "github-copilot", false: "openai"}[credited]; e.Provider.Raw != want || (e.Reported.Credits != nil) != credited {
					t.Errorf("provider = %s, credits %v", e.Provider.Raw, e.Reported.Credits)
				}
				origins[e.Initiator.Value.(string)]++
			}
			// Ningún aviso de un subagente parece otra sesión, que no tendría señales.
			if n := one[int](h, "SELECT COUNT(DISTINCT session_id) FROM session_folders"); n != 1 {
				t.Errorf("notices of %d sessions", n)
			}
			if r := reports[i]; r.Calls != len(uses) || len(r.Malformed)+len(r.Unknown) != 0 || r.LastWork.IsZero() || reports[1-i].Calls != 0 {
				t.Errorf("reports = %+v", reports)
			}
		})
	}
	if origins["agent"] < 10 || origins["subagent"] < 8 || origins["compaction"] < 4 {
		t.Errorf("origins = %v", origins)
	}
}

// copilotChat es una llamada de Copilot CLI. extra añade o, con nil, quita atributos.
func copilotChat(session, span string, end time.Time, extra map[string]any) journal.Line {
	l := journal.Line{Kind: journal.Call, Source: copilotSource, Origin: journal.File, Name: "chat", Trace: "aa", Span: span,
		Start: end.Add(-3 * time.Second), End: end,
		Res: map[string]any{"service.name": "github-copilot", "service.version": "1.0.124"},
		Attrs: map[string]any{
			"gen_ai.conversation.id": session, "gen_ai.provider.name": "github", "gen_ai.request.model": "claude-x", "gen_ai.request.reasoning.level": "medium",
			"gen_ai.usage.input_tokens": number("1040"), "gen_ai.usage.output_tokens": number("50"), "gen_ai.usage.cache_read.input_tokens": number("340"),
			"gen_ai.usage.cache_write.input_tokens": number("90"), "github.copilot.initiator": "user",
		}}
	return with(l, extra)
}

// vscodeChat es una llamada del agente Copilot de VS Code: la misma señal, por el puerto.
func vscodeChat(session, span string, end time.Time, extra map[string]any) journal.Line {
	l := copilotChat(session, span, end, extra)
	l.Origin, l.Res["service.namespace"] = journal.Port, vscodeNamespace
	return l
}

// localChat es una llamada del agente Local. No es una captura: los nombres salen del
// código de su extensión (docs/research/harness-probes.md).
func localChat(origin journal.Origin, session, span string, end time.Time, extra map[string]any) journal.Line {
	return with(journal.Line{Kind: journal.Call, Source: copilotSource, Origin: origin, Name: "chat", Trace: "bb", Span: span,
		Start: end.Add(-3 * time.Second), End: end,
		Res: map[string]any{"service.name": "copilot-chat", "service.version": "0.79.0"},
		Attrs: map[string]any{
			"gen_ai.conversation.id": session, "gen_ai.provider.name": "github", "gen_ai.request.model": "gpt-x", "copilot_chat.request.options": "high",
			"gen_ai.usage.input_tokens": number("1040"), "gen_ai.usage.output_tokens": number("50"), "gen_ai.usage.cache_read.input_tokens": number("340"),
			"gen_ai.usage.cache_creation.input_tokens": number("90"), "copilot_chat.copilot_usage_nano_aiu": number("54614700"),
		}}, extra)
}

// localAnswer es el span de una respuesta del agente Local.
func localAnswer(origin journal.Origin, session, repo, branch string, start, end time.Time) journal.Line {
	return journal.Line{Kind: journal.Work, Source: copilotSource, Origin: origin, Name: "invoke_agent", Trace: "bb", Span: "f0", Start: start, End: end,
		Res:   map[string]any{"service.name": "copilot-chat"},
		Attrs: map[string]any{"gen_ai.conversation.id": session, "github.copilot.git.repository": repo, "github.copilot.git.branch": branch}}
}

func with(l journal.Line, attrs map[string]any) journal.Line {
	for k, v := range attrs {
		if v == nil {
			delete(l.Attrs, k)
			continue
		}
		l.Attrs[k] = v
	}
	return l
}

func copilotNotice(hook, session string, at time.Time) journal.Line {
	return journal.Line{Kind: journal.Folder, Source: copilotSource, Origin: journal.Port, Name: hook, Start: at,
		Attrs: map[string]any{"session": session, "cwd": "/home/ana/a"}}
}

func TestCopilotEquivalences(t *testing.T) {
	cliVersion, localVersion, parent, credits, ms := "1.0.124", "0.79.0", "padre", 0.0546147, 3000
	tokens := event.Tokens{Input: 610, Output: 50, CacheRead: 340, CacheWrite5M: 90} // su entrada incluye la caché
	id := func(kind, trace, span string) string {
		v, err := event.ID(kind, trace, span)
		must(t, err)
		return v
	}
	for name, tc := range map[string]struct {
		line journal.Line
		want event.UsageEvent
	}{
		"terminal": {copilotChat("c", "1", noon, map[string]any{"github.copilot.nano_aiu": number("54614700.0")}), event.UsageEvent{
			EventID: id("copilot_cli", "aa", "1"), Tool: event.Tool{Kind: "copilot_cli", Version: &cliVersion}, Session: event.Session{ExternalID: "c"},
			Model: event.Model{Raw: "claude-x"}, Initiator: event.NewInitiator("agent"), Effort: event.NewEffort("medium"),
		}},
		"VS Code, Copilot": {vscodeChat("c", "1", noon, map[string]any{"github.copilot.nano_aiu": "54614700", "github.copilot.initiator": "sub-agent"}), event.UsageEvent{
			EventID: id("copilot_vscode", "aa", "1"), Tool: event.Tool{Kind: "copilot_vscode", Version: &cliVersion}, Session: event.Session{ExternalID: "c"},
			Model: event.Model{Raw: "claude-x"}, Initiator: event.NewInitiator("subagent"), Effort: event.NewEffort("medium"),
		}},
		"VS Code, Local": {localChat(journal.Port, "c", "1", noon, map[string]any{"copilot_chat.parent_chat_session_id": "padre", "gen_ai.agent.name": "tool/runSubagent"}), event.UsageEvent{
			EventID: id("copilot_vscode", "bb", "1"), Tool: event.Tool{Kind: "copilot_vscode", Version: &localVersion}, Session: event.Session{ExternalID: "c", ParentExternalID: &parent},
			Model: event.Model{Raw: "gpt-x"}, Initiator: event.NewInitiator("subagent"), Effort: event.NewEffort("high"),
		}},
	} {
		c, reason := (&copilotTranslator{}).Call(tc.line)
		if reason != "" {
			t.Fatalf("%s: %s", name, reason)
		}
		tc.want.OccurredAt, tc.want.DurationMs, tc.want.Tokens, tc.want.Speed = noon, &ms, tokens, "standard"
		tc.want.Provider.Raw, tc.want.Reported.Credits = "github-copilot", &credits
		if got := c.Event.Reported.Credits; got == nil || math.Abs(*got-credits) > 1e-12 {
			t.Fatalf("%s: credits = %v", name, got)
		}
		c.Event.Reported.Credits = &credits
		if !reflect.DeepEqual(c.Event, tc.want) {
			t.Errorf("%s:\ngot  %+v\nwant %+v", name, c.Event, tc.want)
		}
	}
}

func TestCopilotInitiators(t *testing.T) {
	local := func(name any) journal.Line {
		return localChat(journal.Port, "c", "1", noon, map[string]any{"gen_ai.agent.name": name})
	}
	cli := func(extra map[string]any) journal.Line { return copilotChat("c", "1", noon, extra) }
	for name, tc := range map[string]struct {
		line journal.Line
		want any
	}{
		"the person":               {cli(nil), "agent"},
		"after a tool":             {cli(map[string]any{"github.copilot.initiator": "agent"}), "agent"},
		"a compaction":             {cli(map[string]any{"github.copilot.initiator": "agent", "github.copilot.request.type": "compaction"}), "compaction"},
		"nobody says":              {cli(map[string]any{"github.copilot.initiator": nil}), nil},
		"Local":                    {local(nil), "agent"},
		"Local, a compaction":      {local("summarizeConversationHistory"), "compaction"},
		"Local, search subagent":   {local("searchSubagentTool"), "subagent"},
		"Local, terminal subagent": {local("executionSubagentTool"), "subagent"},
	} {
		c, reason := (&copilotTranslator{}).Call(tc.line)
		if reason != "" {
			t.Fatalf("%s: %s", name, reason)
		}
		var got any
		if c.Event.Initiator != nil {
			got = c.Event.Initiator.Value
		}
		if got != tc.want {
			t.Errorf("%s: %v, want %v", name, got, tc.want)
		}
	}
}

// De quién es cada llamada, con la lista de canales que publica el servidor: la misma regla
// en los tres agentes.
func TestCopilotChannels(t *testing.T) {
	list := jsonFile[struct{ Items []api.Channel }](t, filepath.Join("..", "..", "..", "contracts", "fixtures", "channels.json"))
	nano := func(l journal.Line) string {
		if text(l.Res, "service.name") == localService {
			return "copilot_chat.copilot_usage_nano_aiu"
		}
		return "github.copilot.nano_aiu"
	}
	for agent, tc := range map[string]struct {
		kind string
		line func() journal.Line
	}{
		"terminal":         {copilotCLIKind, func() journal.Line { return copilotChat("c", "1", noon, nil) }},
		"VS Code, Copilot": {copilotVSCodeKind, func() journal.Line { return vscodeChat("c", "1", noon, nil) }},
		"VS Code, Local":   {copilotVSCodeKind, func() journal.Line { return localChat(journal.Port, "c", "1", noon, nil) }},
	} {
		for name, call := range map[string]struct {
			nano, provider, server any
			queued                 bool
			discarded              string
		}{
			"GitHub":                         {number("1000000"), "github", nil, true, ""},
			"GitHub, with a model of Claude": {number("1000000"), "anthropic", true, true, ""},
			"GitHub, without credits":        {nil, "github", nil, true, ""},
			"no provider":                    {nil, nil, nil, true, ""},
			"own key":                        {nil, "anthropic", true, false, "anthropic"},
			"own model":                      {nil, "openai", nil, false, "openai"},
			"own key that says github":       {nil, "github", true, false, "personal-key"},
		} {
			h := newHarness(t)
			h.filter = channels.NewFilter(list.Items)
			l := tc.line()
			h.receive(with(l, map[string]any{nano(l): call.nano, "gen_ai.provider.name": call.provider, "server.address": call.server}),
				copilotNotice("agentStop", "c", noon.Add(time.Second)))
			i := slices.Index(copilot.Kinds, tc.kind)
			r := h.pass(copilot)[i]
			uses := h.send()
			if len(r.Malformed) != 0 || (len(uses) == 1) != call.queued || r.Calls != 1 {
				t.Errorf("%s, %s: %+v", agent, name, r)
			}
			for _, e := range uses {
				if e.Provider.Raw != "github-copilot" || (e.Reported.Credits != nil) != (call.nano != nil) {
					t.Errorf("%s, %s: %+v", agent, name, e)
				}
			}
			want := map[string]int64{}
			if call.discarded != "" {
				want[call.discarded] = 1
				if n := one[int](h, "SELECT count FROM discarded_channels WHERE tool_kind = ? AND provider_raw = ?", tc.kind, call.discarded); n != 1 {
					t.Errorf("%s, %s: %d discarded", agent, name, n)
				}
			}
			if !reflect.DeepEqual(r.Discarded, want) {
				t.Errorf("%s, %s: discarded %v", agent, name, r.Discarded)
			}
		}
	}
}

func jsonFile[T any](t *testing.T, path string) (v T) {
	t.Helper()
	lines := jsonLines(t, path, func(b []byte) (string, error) { return string(b), nil })
	must(t, json.Unmarshal([]byte(strings.Join(lines, "\n")), &v))
	return v
}

func TestCopilotCallsThatDoNotCount(t *testing.T) {
	noTokens := map[string]any{"gen_ai.usage.input_tokens": nil, "gen_ai.usage.output_tokens": nil}
	const none = "" // ni uso ni malformada
	for name, tc := range map[string]struct {
		line journal.Line
		want string
	}{
		"edit suggestion":          {localChat(journal.Port, "c", "1", noon, map[string]any{"gen_ai.agent.name": "XtabProvider", "copilot_chat.copilot_usage_nano_aiu": nil}), none},
		"title, for free":          {localChat(journal.Port, "c", "1", noon, map[string]any{"copilot_chat.copilot_usage_nano_aiu": number("0")}), none},
		"included model":           {copilotChat("c", "1", noon, map[string]any{"github.copilot.nano_aiu": number("0")}), none},
		"failed":                   {with(copilotChat("c", "1", noon, map[string]any{"error.type": true}), noTokens), none},
		"cut":                      {with(copilotChat("c", "1", noon, map[string]any{"gen_ai.response.finish_reasons": "interrupted"}), noTokens), none},
		"cut in Local":             {with(localChat(journal.Port, "c", "1", noon, map[string]any{"gen_ai.response.finish_reasons": "cancelled", "copilot_chat.copilot_usage_nano_aiu": nil}), noTokens), none},
		"no tokens and no failure": {with(copilotChat("c", "1", noon, nil), noTokens), "missing_tokens"},
		"half of the tokens":       {copilotChat("c", "1", noon, map[string]any{"gen_ai.usage.output_tokens": nil, "error.type": true}), "missing_tokens"},
		"own key and no conversation": {localChat(journal.Port, "c", "1", noon, map[string]any{
			"gen_ai.conversation.id": nil, "gen_ai.provider.name": "anthropic", "server.address": true, "copilot_chat.copilot_usage_nano_aiu": nil,
		}), none},
		"no conversation":       {copilotChat("c", "1", noon, map[string]any{"gen_ai.conversation.id": nil}), "missing_key"},
		"no span":               {copilotChat("c", "", noon, nil), "missing_key"},
		"no time":               {copilotChat("c", "1", time.Time{}, nil), "missing_time"},
		"more cache than input": {copilotChat("c", "1", noon, map[string]any{"gen_ai.usage.cache_read.input_tokens": number("1000")}), "cache_exceeds_input"},
	} {
		if c, reason := (&copilotTranslator{}).Call(tc.line); reason != tc.want || c != nil {
			t.Errorf("%s: %+v, %q", name, c, reason)
		}
	}
	// Una cortada con tokens cuenta: se ha cobrado.
	if c, _ := (&copilotTranslator{}).Call(copilotChat("c", "1", noon, map[string]any{"gen_ai.response.finish_reasons": "interrupted"})); c == nil {
		t.Error("a cut call with tokens does not count")
	}
}

// Una respuesta larga deja sus llamadas esperando varias pasadas, y todas salen con la
// carpeta del aviso que salta al acabar: el primero posterior, no el último.
func TestCopilotLongAnswer(t *testing.T) {
	h := newHarness(t)
	h.receive(copilotNotice("agentStop", "c", noon.Add(-time.Minute))) // el de la respuesta anterior
	for i := range 4 {
		h.receive(copilotChat("c", itoa(i), h.now, nil))
		if r := h.pass(copilot)[0]; r.Waiting != i+1 || len(h.send()) != 0 {
			t.Fatalf("report = %+v", r)
		}
		h.now = h.now.Add(time.Minute)
	}
	stop, later := copilotNotice("agentStop", "c", h.now), copilotNotice("sessionEnd", "c", h.now.Add(time.Second))
	later.Attrs["cwd"] = "/home/ana/otra"
	h.receive(later, stop)
	h.now = h.now.Add(time.Minute)
	r := h.pass(copilot)[0]
	uses := h.send()
	if r.Waiting != 0 || len(uses) != 4 {
		t.Fatalf("report %+v, %d uses", r, len(uses))
	}
	for _, e := range uses {
		if value(e.Context.Path) != "~/a" {
			t.Errorf("path = %s", value(e.Context.Path))
		}
	}
}

// El span de la respuesta de Copilot CLI llega antes que el aviso, que sale de otro proceso, y
// no dice la carpeta: hay que esperar.
func TestCopilotAnswerIsNotTheFolder(t *testing.T) {
	h := newHarness(t)
	answer := localAnswer(journal.File, "c", "acme/proyecto", "main", noon.Add(-time.Minute), noon.Add(time.Second))
	answer.Res["service.name"] = "github-copilot"
	h.receive(copilotChat("c", "1", noon, nil), answer)
	h.pass(copilot)
	if n := one[int](h, "SELECT COUNT(*) FROM session_folders"); n != 0 {
		t.Errorf("%d folders", n)
	}
	h.now = h.now.Add(time.Minute)
	h.receive(copilotNotice("agentStop", "c", noon.Add(2*time.Second)))
	h.pass(copilot)
	if uses := h.send(); len(uses) != 1 || value(uses[0].Context.Path) != "~/a" {
		t.Fatalf("uses = %+v", uses)
	}
}

// `copilot -p "/compact"` no avisa: a las 24 h sale con la carpeta del aviso anterior de su
// sesión, y sin ninguno, sin carpeta.
func TestCopilotCompactionWithoutNotice(t *testing.T) {
	h := newHarness(t)
	h.receive(copilotNotice("agentStop", "c", noon.Add(-time.Minute)), copilotChat("c", "1", noon, map[string]any{"github.copilot.request.type": "compaction"}),
		copilotChat("nueva", "2", noon, nil))
	h.pass(copilot)
	h.now = noon.Add(maxWait - time.Second)
	if h.pass(copilot); len(h.send()) != 0 {
		t.Fatal("it left early")
	}
	h.now = noon.Add(maxWait)
	h.pass(copilot)
	got := map[string]string{}
	for _, e := range h.send() {
		got[e.Session.ExternalID] = value(e.Context.Path)
	}
	if want := map[string]string{"c": "~/a", "nueva": "<null>"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("folders = %v", got)
	}
}

// localUses pasa unas señales del agente Local y devuelve los contextos con que salen.
func localUses(t *testing.T, lines ...journal.Line) []string {
	t.Helper()
	h := newHarness(t)
	h.receive(lines...)
	h.pass(copilot)
	h.now = h.now.Add(time.Minute)
	h.pass(copilot)
	var out []string
	for _, e := range h.send() {
		if e.Context.Path != nil || e.Context.PathKind != nil {
			t.Errorf("context = %+v", e.Context)
		}
		out = append(out, value(e.Context.Repo)+" "+value(e.Context.Branch))
	}
	return out
}

func TestLocalAgentRepoAndBranch(t *testing.T) {
	start := noon.Add(-10 * time.Second)
	for repo, want := range map[string]string{
		"Acme/Proyecto":                 "github.com/acme/proyecto 56-cambio",
		"git.example.com/Acme/Proyecto": "git.example.com/acme/proyecto 56-cambio",
		// Una URL SSH le llega como https, con el alias en el sitio del host (D66).
		"github-trabajo/acme/proyecto": "github.com/acme/proyecto 56-cambio",
		"":                             "<null> 56-cambio",
	} {
		for _, origin := range []journal.Origin{journal.Port, journal.File} {
			if got := localUses(t, localChat(origin, "c", "1", noon, nil), localAnswer(origin, "c", repo, "56-cambio", start, noon)); !reflect.DeepEqual(got, []string{want}) {
				t.Errorf("%q by %s: %q", repo, origin, got)
			}
		}
	}
	// Al compactar, la llamada puede llevar otra conversación que su respuesta: las une la
	// traza.
	if got := localUses(t, localChat(journal.Port, "c", "1", noon, nil), localChat(journal.Port, "sesión de VS Code", "2", noon, nil),
		localAnswer(journal.Port, "c", "acme/proyecto", "main", start, noon)); !reflect.DeepEqual(got, []string{"github.com/acme/proyecto main", "github.com/acme/proyecto main"}) {
		t.Errorf("other conversation: %q", got)
	}
	// Espera a su respuesta: la anterior de la misma conversación no la contiene.
	if got := localUses(t, localAnswer(journal.Port, "c", "acme/otro", "main", start, noon.Add(-5*time.Second)), localChat(journal.Port, "c", "1", noon, nil)); got != nil {
		t.Errorf("did not wait: %q", got)
	}
}

// Según su código, el agente Local ejecuta también el hook: con el aviso y el span de la
// respuesta, vale la carpeta.
func TestLocalAgentWithNotice(t *testing.T) {
	h := newHarness(t)
	h.receive(localChat(journal.Port, "c", "1", noon, nil), localAnswer(journal.Port, "c", "acme/proyecto", "main", noon.Add(-time.Minute), noon.Add(time.Second)),
		copilotNotice("agentStop", "c", noon.Add(time.Second)))
	h.pass(copilot)
	if uses := h.send(); len(uses) != 1 || value(uses[0].Context.Path) != "~/a" || uses[0].Context.Repo != nil {
		t.Fatalf("uses = %+v", uses)
	}
}

// Lo que la extensión de VS Code escribe en el fichero de Copilot CLI cuenta solo si el
// puerto no trae esa conversación, llegue antes o después, y también al releer.
func TestCopilotCopiesCountOnce(t *testing.T) {
	copyOf := func(session, span string) journal.Line { return localChat(journal.File, session, span, noon, nil) }
	original := func(session, span string) journal.Line {
		return vscodeChat(session, span, noon, map[string]any{"github.copilot.nano_aiu": number("1000000")})
	}
	failed := map[string]any{"error.type": true, "github.copilot.nano_aiu": nil, "gen_ai.usage.input_tokens": nil, "gen_ai.usage.output_tokens": nil}
	stop := copilotNotice("agentStop", "c", noon.Add(time.Second))
	for name, tc := range map[string]struct {
		passes [][]journal.Line
		want   int
	}{
		"copy first":        {[][]journal.Line{{copyOf("c", "1"), stop}, {original("c", "2")}}, 1},
		"copy last":         {[][]journal.Line{{original("c", "2"), stop}, {copyOf("c", "1")}}, 1},
		"at once":           {[][]journal.Line{{copyOf("c", "1"), original("c", "2"), stop}}, 1},
		"only in the file":  {[][]journal.Line{{copyOf("c", "1"), stop}}, 1},
		"two conversations": {[][]journal.Line{{copyOf("c", "1"), copyOf("local", "3"), original("c", "2"), stop, copilotNotice("agentStop", "local", noon.Add(time.Second))}}, 2},
		// Local envía a un solo sitio: si cambia, lo del fichero no es copia de nada.
		"Local, by both ways": {[][]journal.Line{{localChat(journal.Port, "c", "3", noon, nil), stop}, {copyOf("c", "1")}}, 2},
		// La del puerto falló o no costó nada: no cuenta esa conversación.
		"a failure by the port":   {[][]journal.Line{{with(original("c", "2"), failed)}, {copyOf("c", "1"), stop}}, 1},
		"a free call by the port": {[][]journal.Line{{with(original("c", "2"), map[string]any{"github.copilot.nano_aiu": number("0")})}, {copyOf("c", "1"), stop}}, 1},
		"another port call":       {[][]journal.Line{{copyOf("c", "1"), stop, original("otra", "2")}}, 1},
	} {
		h := newHarness(t)
		var uses []event.UsageEvent
		pass := func() {
			h.pass(copilot)
			h.restart()
			uses = append(uses, h.send()...)
			h.now = h.now.Add(time.Minute)
		}
		for _, lines := range tc.passes {
			h.receive(lines...)
			pass()
		}
		pass()
		pass()
		n := one[int](h, "SELECT COUNT(*) FROM waiting_calls")
		if want := tc.want; len(uses) != want || name != "another port call" && n != 0 {
			t.Errorf("%s: %d uses, %d waiting", name, len(uses), n)
		}
		first := ids(uses)
		uses = nil
		h.resync(copilotVSCodeKind, noon.AddDate(0, 0, -1))
		pass()
		pass()
		if got := ids(uses); !slices.Equal(got, first) {
			t.Errorf("%s: a reread gives %d uses, want %d", name, len(got), len(first))
		}
	}
}

// El mismo span por los dos caminos es una llamada: no se pierde porque esperara la que
// llegó por el fichero, ni sale dos veces.
func TestCopilotSameSpanTwice(t *testing.T) {
	byPort := vscodeChat("c", "1", noon, nil)
	byFile := vscodeChat("c", "1", noon, nil)
	byFile.Origin = journal.File
	stop := copilotNotice("agentStop", "c", noon.Add(time.Second))
	for name, passes := range map[string][][]journal.Line{
		"file first":        {{byFile}, {byPort}, {stop}},
		"port first":        {{byPort}, {byFile}, {stop}},
		"file, after it":    {{byPort, stop}, {byFile}},
		"both in one batch": {{byFile, byPort, stop}},
		"file read twice":   {{byFile}, {byPort}, {byFile}, {stop}},
	} {
		h := newHarness(t)
		got := map[string]int{}
		for _, lines := range append(passes, nil, nil) {
			h.receive(lines...)
			h.pass(copilot)
			h.restart()
			for _, e := range h.send() {
				got[e.EventID]++ // repetido con la misma clave, el servidor lo reconoce
			}
			h.now = h.now.Add(time.Minute)
		}
		if n := one[int](h, "SELECT COUNT(*) FROM waiting_calls"); len(got) != 1 || n != 0 {
			t.Errorf("%s: %d uses, %d waiting", name, len(got), n)
		}
	}
}

// Se queda el equipo apagado con esa llamada esperando. Al volver, lo nuevo se lee antes de
// mirarla, y no se puede haber olvidado que vale por las dos.
func TestCopilotSameSpanAfterDaysOff(t *testing.T) {
	h := newHarness(t)
	byFile, byPort := vscodeChat("c", "1", noon, nil), vscodeChat("c", "1", noon, nil)
	byFile.Origin = journal.File
	byFile.At, byPort.At = noon, noon.Add(time.Second)
	h.replay([]journal.Line{byFile, byPort})
	h.pass(copilot)
	later := copilotChat("otra", "2", noon.Add(72*time.Hour), nil)
	later.At = noon.Add(72 * time.Hour)
	h.replay([]journal.Line{later})
	h.pass(copilot)
	h.now = h.now.Add(time.Minute)
	h.pass(copilot)
	if uses := h.send(); len(uses) != 1 || uses[0].Session.ExternalID != "c" || uses[0].Context.Path != nil {
		t.Fatalf("uses = %+v", uses)
	}
}

// La extensión de VS Code puede escribir en el fichero el span de una respuesta en la misma
// conversación que el agente Copilot. No dice la carpeta: las llamadas de este esperan a su aviso.
func TestLocalAnswerIsNotTheFolderOfCopilot(t *testing.T) {
	h := newHarness(t)
	h.receive(vscodeChat("c", "1", noon, nil), localAnswer(journal.File, "c", "acme/proyecto", "main", noon.Add(-time.Minute), noon.Add(time.Second)))
	h.pass(copilot)
	h.now = h.now.Add(time.Minute)
	h.receive(copilotNotice("agentStop", "c", noon.Add(2*time.Second)))
	h.pass(copilot)
	if uses := h.send(); len(uses) != 1 || value(uses[0].Context.Path) != "~/a" {
		t.Fatalf("uses = %+v", uses)
	}
}

func TestCopilotForgets(t *testing.T) {
	var tr copilotTranslator
	see := func(l journal.Line, at time.Time) {
		l.At = at
		tr.Observe(l)
	}
	see(vscodeChat("c", "1", noon, nil), noon)
	see(localChat(journal.File, "l", "2", noon, nil), noon)
	if len(tr.Port) != 1 || len(tr.Copies) != 1 || len(tr.Traces) != 1 {
		t.Fatalf("state = %+v", tr)
	}
	see(copilotChat("x", "3", noon, nil), noon.Add(copilotMemory+time.Minute))
	if len(tr.Port) != 1 || len(tr.Copies) != 0 || len(tr.Traces) != 0 {
		t.Fatalf("two days later = %+v", tr)
	}
	see(copilotChat("x", "4", noon, nil), noon.Add(folderLife+time.Minute))
	if len(tr.Port) != 0 {
		t.Fatalf("a month later = %+v", tr)
	}
}

// Quién paga Claude y Codex dentro de VS Code, según su código.
func TestWhoPaysInVSCode(t *testing.T) {
	for name, tc := range map[string]struct {
		namespace string
		attrs     map[string]any
		payer     string
	}{
		"terminal":                       {"", nil, ""},
		"terminal, with a gateway":       {"", map[string]any{"anthropic.custom_base_url": true}, ""},
		"through Copilot":                {vscodeNamespace, map[string]any{"anthropic.custom_base_url": true}, "github-copilot"},
		"with the account of the person": {vscodeNamespace, map[string]any{"anthropic.custom_base_url": false}, "anthropic"},
		"Codex":                          {vscodeNamespace, nil, "github-copilot"},
	} {
		if got, ok := vscodePayer(journal.Line{Res: map[string]any{"service.namespace": tc.namespace}, Attrs: tc.attrs}); got != tc.payer || ok != (tc.payer != "") {
			t.Errorf("%s: %q, %v", name, got, ok)
		}
	}
	l := claudeCall("s", "r", noon, map[string]any{"anthropic.custom_base_url": true})
	if c, _ := (&claudeTranslator{}).Call(l); c.Event.Provider.Raw != "anthropic" {
		t.Errorf("in the terminal: %s", c.Event.Provider.Raw)
	}
	l.Res["service.namespace"] = vscodeNamespace
	if c, _ := (&claudeTranslator{}).Call(l); c.Event.Provider.Raw != "github-copilot" {
		t.Errorf("in VS Code: %s", c.Event.Provider.Raw)
	}
}
