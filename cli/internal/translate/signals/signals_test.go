package signals

import (
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/gitctx"
	"github.com/hiberus-industria/forge/cli/internal/journal"
)

func n(s string) json.Number { return json.Number(s) }

func num(s string) *json.Number { v := n(s); return &v }

// filter pasa una señal por todas las tablas.
func filter(t *testing.T, r Raw) journal.Line {
	t.Helper()
	l, ok := Filter(Tools(), r)
	if !ok {
		t.Fatalf("dropped: %+v", r)
	}
	return l
}

// La lista blanca, copiada de 12-telemetry.md § Qué se guarda: lo que se cae de una
// tabla se pierde para siempre, porque no está en ningún otro sitio. Con su tipo, si
// no es un texto corto: con otro, el valor se perdería igual.
func TestWhitelist(t *testing.T) {
	claudeEvent := "session.id event.timestamp event.sequence:number"
	want := []struct {
		source, name string
		kind         journal.Kind
		signal       Signal
		attrs        string
	}{
		{"claude_code", "api_request", journal.Call, Log, `session.id event.timestamp event.sequence:number request_id request_status agent_id query_source:filtered model effort speed
			input_tokens:number output_tokens:number cache_read_tokens:number cache_creation_5m_tokens:number cache_creation_1h_tokens:number cost_usd:number duration_ms:number context_window_size:number anthropic.custom_base_url:flag`},
		{"claude_code", "assistant_response", journal.Work, Log, claudeEvent},
		{"claude_code", "", journal.Event, Log, claudeEvent}, // los demás, con su nombre
		{"codex", "response.completed", journal.Call, Log, `conversation.id event.timestamp app.version originator model model_reasoning_effort
			input_token_count:number output_token_count:number cached_token_count:number cache_write_token_count:number`},
		{"codex", "run_sampling_request", journal.Work, Span, "cwd:path turn_id"},
		{"codex", "codex.sampling", journal.Event, Span, "conversation.id turn.id"},
		{"codex", "codex.compaction", journal.Event, Span, "conversation.id turn.id"},
		{"copilot", "chat", journal.Call, Span, `gen_ai.conversation.id gen_ai.provider.name server.address:present gen_ai.request.model gen_ai.request.reasoning.level
			gen_ai.usage.input_tokens:number gen_ai.usage.output_tokens:number gen_ai.usage.cache_read.input_tokens:number gen_ai.usage.cache_write.input_tokens:number
			github.copilot.nano_aiu:number github.copilot.initiator github.copilot.request.type error.type:present gen_ai.response.finish_reasons:filtered
			gen_ai.usage.cache_creation.input_tokens:number copilot_chat.copilot_usage_nano_aiu:number copilot_chat.parent_chat_session_id gen_ai.agent.name:filtered copilot_chat.request.options:filtered`},
		{"copilot", "invoke_agent", journal.Work, Span, "gen_ai.conversation.id github.copilot.git.repository:filtered github.copilot.git.branch"},
		{"opencode", "SessionStep.attempt", journal.Call, Span, `session.id gen_ai.provider.name gen_ai.request.model gen_ai.usage.input_tokens:number gen_ai.usage.output_tokens:number
			gen_ai.usage.cache_read.input_tokens:number gen_ai.usage.cache_creation.input_tokens:number opencode.usage.cost_usd:number error.type:present effect.fiber.interrupted:flag`},
		{"opencode", "LLM.compile", journal.Work, Span, "session.id"},
		{"opencode", "SessionCompaction.compact", journal.Event, Span, "session.id"},
		{"opencode", "SessionCompaction.background", journal.Event, Span, "session.id"},
		{"opencode", "SessionMove.move", journal.Event, Span, ""},
	}
	names := func(list []Attr) []string {
		var out []string
		for _, a := range list {
			out = append(out, a.Name+typeOf(a))
		}
		slices.Sort(out)
		return out
	}
	i := 0
	for _, tool := range Tools() {
		for _, rec := range tool.Records {
			if i == len(want) {
				t.Fatalf("%s %q is not in the list", tool.Source, rec.Name)
			}
			w := want[i]
			i++
			if tool.Source != w.source || rec.Name != w.name || rec.Kind != w.kind || rec.Signal != w.signal {
				t.Errorf("got %s %q (%s, signal %d), want %+v", tool.Source, rec.Name, rec.Kind, rec.Signal, w)
			}
			if got, w := names(rec.Attrs), slices.Sorted(slices.Values(strings.Fields(w.attrs))); !slices.Equal(got, w) {
				t.Errorf("%s %q:\ngot  %v\nwant %v", tool.Source, rec.Name, got, w)
			}
			for _, a := range rec.Attrs {
				if rec.Kind == journal.Call && slices.Contains(tool.Ignored, a.Name) {
					t.Errorf("%s: %s is both kept and ignored", tool.Source, a.Name)
				}
			}
		}
	}
	if i != len(want) {
		t.Errorf("%d records, want %d", i, len(want))
	}
	if got := names(resource); !slices.Equal(got, []string{"service.name", "service.namespace", "service.version"}) {
		t.Errorf("resource = %v", got)
	}
}

// typeOf dice de qué tipo es un atributo por lo que deja pasar. «filtered» son los que
// pueden traer texto de la persona, cada uno con su test.
func typeOf(a Attr) string {
	keeps := func(v any) bool {
		got, ok := a.clean(v)
		return ok && got == v
	}
	switch got, _ := a.clean("dos palabras"); {
	case got == true:
		return ":present"
	case keeps(true):
		return ":flag"
	case keeps(n("37")):
		return ":number"
	case keeps(strings.Repeat("a", 4096)) && !keeps(strings.Repeat("a", 4097)):
		return ":path"
	case keeps(strings.Repeat("a", 256)) && !keeps(strings.Repeat("a", 257)):
		return ""
	}
	return ":filtered"
}

func TestClaudeCode(t *testing.T) {
	at := time.Date(2026, 12, 24, 9, 0, 0, 0, time.UTC)
	got := filter(t, Raw{
		Signal: Log, Start: at,
		Res: map[string]any{"service.name": "claude-code", "service.version": "2.1.345", "host.name": "equipo"},
		Attrs: map[string]any{
			"event.name": "api_request", "session.id": "s", "request_id": "r", "event.sequence": n("4"), "event.timestamp": "2026-12-24T09:00:00Z",
			"model": "m", "input_tokens": n("649"), "output_tokens": n("11"), "cache_creation_5m_tokens": n("31"), "cost_usd": n("8.1e-05"),
			"speed": "normal", "query_source": "compact", "user.email": "a@example.com", "terminal.type": "xterm", "ttft_ms": n("9"),
			"brand_new_tokens": n("37"), "brand_new_text": "hola",
		},
	})
	want := journal.Line{
		Kind: journal.Call, Source: "claude_code", Name: "api_request", Start: at,
		Res: map[string]any{"service.name": "claude-code", "service.version": "2.1.345"},
		Attrs: map[string]any{
			"session.id": "s", "request_id": "r", "event.sequence": n("4"), "event.timestamp": "2026-12-24T09:00:00Z",
			"model": "m", "input_tokens": n("649"), "output_tokens": n("11"), "cache_creation_5m_tokens": n("31"), "cost_usd": n("8.1e-05"),
			"speed": "normal", "query_source": "compact",
		},
		Unknown: map[string]*json.Number{"brand_new_tokens": num("37"), "brand_new_text": nil},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got  %+v\nwant %+v", got, want)
	}

	// Los demás eventos, solo con su número de orden: nada desconocido.
	got = filter(t, Raw{Signal: Log, Attrs: map[string]any{
		"event.name": "user_prompt", "event.sequence": n("3"), "session.id": "s", "event.timestamp": "x", "prompt": "12345", "prompt_length": n("5"),
	}})
	if got.Kind != journal.Event || got.Name != "user_prompt" || got.Unknown != nil || len(got.Attrs) != 3 {
		t.Fatalf("event = %+v", got)
	}
	if got = filter(t, Raw{Signal: Log, Attrs: map[string]any{"event.name": "Texto de la persona", "event.sequence": n("3")}}); got.Name != "other" {
		t.Fatalf("name = %q", got.Name)
	}
	if got = filter(t, Raw{Signal: Log, Attrs: map[string]any{"event.name": "assistant_response", "event.sequence": n("3")}}); got.Kind != journal.Work {
		t.Fatalf("work = %+v", got)
	}
	// El log de otro programa no es de Claude Code.
	if l, ok := Filter(Tools(), Raw{Signal: Log, Attrs: map[string]any{"event.name": "copilot_chat.session.start", "session.id": "s"}}); ok {
		t.Fatalf("kept %+v", l)
	}
}

func TestQuerySourceNeverNamesAnAgent(t *testing.T) {
	for in, want := range map[string]any{
		"compact": "compact", "prompt_suggestion": "prompt_suggestion", "generate_session_title": "generate_session_title",
		"compactador-de-ana": nil, "agent:builtin:general-purpose": nil, "sdk": nil,
	} {
		got := filter(t, Raw{Signal: Log, Attrs: map[string]any{"event.name": "api_request", "query_source": in}})
		if got.Attrs["query_source"] != want || len(got.Unknown) != 0 {
			t.Errorf("%s: %+v", in, got)
		}
	}
}

func TestCodex(t *testing.T) {
	completed := func(extra map[string]any) Raw {
		attrs := map[string]any{"event.name": "codex.sse_event", "event.kind": "response.completed", "conversation.id": "c", "duration_ms": "0"}
		for k, v := range extra {
			attrs[k] = v
		}
		return Raw{Signal: Log, Attrs: attrs}
	}
	// Los números, como llegan: la clave del uso se forma con ellos.
	got := filter(t, completed(map[string]any{"input_token_count": "1040", "output_token_count": "50", "cached_token_count": n("340"), "originator": "codex_exec", "user.email": "a@example.com"}))
	want := map[string]any{"conversation.id": "c", "input_token_count": "1040", "output_token_count": "50", "cached_token_count": n("340"), "originator": "codex_exec"}
	if got.Kind != journal.Call || !reflect.DeepEqual(got.Attrs, want) || len(got.Unknown) != 0 {
		t.Fatalf("call = %+v", got)
	}
	// Cada llamada deja otro registro igual sin tokens: no cuenta.
	if l, ok := Filter(Tools(), completed(nil)); ok {
		t.Fatalf("kept %+v", l)
	}
	// Con los nombres cambiados, los números quedan apuntados.
	got = filter(t, completed(map[string]any{"output_tokens_total": "50"}))
	if u := got.Unknown["output_tokens_total"]; u == nil || *u != "50" {
		t.Fatalf("renamed = %+v", got)
	}

	// Una carpeta puede ser mucho más larga que un nombre: se guarda entera.
	long := "/home/dev/" + strings.Repeat("carpeta/", 60)
	if got = filter(t, Raw{Signal: Span, Name: "run_sampling_request", Attrs: map[string]any{"cwd": long}}); got.Attrs["cwd"] != long {
		t.Fatalf("long cwd = %+v", got)
	}
	got = filter(t, Raw{Signal: Span, Name: "run_sampling_request", Trace: "AB12", Span: "01", Parent: "02", Attrs: map[string]any{"cwd": "/home/dev/a\x00b", "turn_id": "t", "model": "m"}})
	if got.Kind != journal.Work || got.Trace != "ab12" || got.Span != "01" || got.Parent != "02" || !reflect.DeepEqual(got.Attrs, map[string]any{"cwd": "/home/dev/ab", "turn_id": "t"}) || got.Unknown != nil {
		t.Fatalf("work = %+v", got)
	}
	for _, name := range []string{"codex.sampling", "codex.compaction"} {
		got = filter(t, Raw{Signal: Span, Name: name, Attrs: map[string]any{"conversation.id": "c", "turn.id": "t", "code.file.path": "x"}})
		if got.Kind != journal.Event || !reflect.DeepEqual(got.Attrs, map[string]any{"conversation.id": "c", "turn.id": "t"}) {
			t.Fatalf("%s = %+v", name, got)
		}
	}
	if l, ok := Filter(Tools(), Raw{Signal: Span, Name: "handle_responses", Attrs: map[string]any{"gen_ai.usage.output_tokens": n("5")}}); ok {
		t.Fatalf("kept %+v", l)
	}
}

func TestCopilotNeverKeepsAnAgentName(t *testing.T) {
	const invented = "revisor-de-ana"
	for _, r := range []Raw{
		{Signal: Span, Name: "invoke_agent " + invented, Attrs: map[string]any{"gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": invented, "gen_ai.conversation.id": "c"}},
		{Signal: Span, Name: "chat gpt-5.4", Attrs: map[string]any{"gen_ai.operation.name": "chat", "gen_ai.agent.name": invented, "gen_ai.conversation.id": "c", "github.copilot.initiator": "sub-agent"}},
		{Signal: Span, Name: "chat gpt-5.4", Attrs: map[string]any{"gen_ai.operation.name": "chat", "gen_ai.agent.name": "tool/runSubagent-" + invented}},
	} {
		b, err := json.Marshal(filter(t, r))
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(b), invented) {
			t.Errorf("%s: %s", r.Name, b)
		}
	}
}

func TestCopilotCall(t *testing.T) {
	got := filter(t, Raw{Signal: Span, Name: "chat claude-x", Attrs: map[string]any{
		"gen_ai.operation.name": "chat", "gen_ai.provider.name": "github", "gen_ai.usage.input_tokens": n("1116"), "github.copilot.nano_aiu": n("1000116.0"),
		"copilot_chat.copilot_usage_nano_aiu": n("5"), "gen_ai.usage.cache_creation.input_tokens": n("6"),
		"gen_ai.agent.name": "summarizeConversationHistory-full", "copilot_chat.request.options": `{"prediction":{"content":"func main() {}"},"reasoning":{"effort":"high"}}`,
		"server.address": "modelos.interno.example", "server.port": n("443"), "error.type": "Un error de la persona", "gen_ai.response.finish_reasons": []any{"interrupted"},
	}})
	want := map[string]any{
		"gen_ai.provider.name": "github", "gen_ai.usage.input_tokens": n("1116"), "github.copilot.nano_aiu": n("1000116.0"),
		"copilot_chat.copilot_usage_nano_aiu": n("5"), "gen_ai.usage.cache_creation.input_tokens": n("6"),
		"gen_ai.agent.name": "summarizeConversationHistory", "copilot_chat.request.options": "high",
		"server.address": true, "error.type": true, "gen_ai.response.finish_reasons": "interrupted",
	}
	if got.Name != "chat" || !reflect.DeepEqual(got.Attrs, want) || len(got.Unknown) != 0 {
		t.Fatalf("got %+v", got)
	}
	if l, ok := Filter(Tools(), Raw{Signal: Span, Name: "chat x", Attrs: map[string]any{"gen_ai.operation.name": "embeddings"}}); ok {
		t.Fatalf("kept %+v", l)
	}
}

// El agente Local llama a sus peticiones por su nombre, a veces con algo detrás, y con
// «retry-» delante si las repite.
func TestLocalRequestNames(t *testing.T) {
	for in, want := range map[string]any{
		"XtabProvider": "XtabProvider", "summarizeConversationHistory": "summarizeConversationHistory", "summarizeConversationHistory-simple": "summarizeConversationHistory",
		"tool/runSubagent": "tool/runSubagent", "tool/runSubagent-revisor-de-ana": "tool/runSubagent", "searchSubagentTool": "searchSubagentTool", "executionSubagentTool": "executionSubagentTool",
		"retry-server-error-tool/runSubagent-revisor-de-ana": "tool/runSubagent", "retry-error-retry-summarizeConversationHistory-full": "summarizeConversationHistory",
		"panel/editAgent": nil, "retry-server-error-panel/editAgent": nil, "revisor-de-ana": nil, "mi tool/runSubagent": nil,
	} {
		got := filter(t, Raw{Signal: Span, Attrs: map[string]any{"gen_ai.operation.name": "chat", "gen_ai.agent.name": in}})
		if got.Attrs["gen_ai.agent.name"] != want || len(got.Unknown) != 0 {
			t.Errorf("%s: %+v", in, got)
		}
	}
}

// Lo demás que trae una llamada del agente Local, según su código: ni se guarda ni cuenta
// como desconocido.
func TestLocalAttributesAreKnown(t *testing.T) {
	attrs := map[string]any{"gen_ai.operation.name": "chat", "gen_ai.response.finish_reasons": []any{"cancelled"}}
	for _, name := range strings.Fields(`copilot_chat.canceled copilot_chat.chat_session_id copilot_chat.debug_log_label copilot_chat.reasoning_content
		copilot_chat.request.max_prompt_tokens copilot_chat.request.shape copilot_chat.server_request_id copilot_chat.session_id copilot_chat.time_to_first_token
		copilot_chat.user_request gen_ai.input.messages gen_ai.output.messages gen_ai.request.max_tokens gen_ai.request.stream gen_ai.request.temperature
		gen_ai.request.top_p gen_ai.response.id gen_ai.response.model gen_ai.response.time_to_first_chunk gen_ai.system_instructions gen_ai.tool.definitions
		gen_ai.usage.reasoning.output_tokens gen_ai.usage.reasoning_tokens`) {
		attrs[name] = "CENTINELA"
	}
	got := filter(t, Raw{Signal: Span, Attrs: attrs})
	if !reflect.DeepEqual(got.Attrs, map[string]any{"gen_ai.response.finish_reasons": "cancelled"}) || len(got.Unknown) != 0 {
		t.Fatalf("got %+v", got)
	}
}

func TestEffort(t *testing.T) {
	clean := effort("x")[0].clean
	for in, want := range map[string]any{
		`{"reasoning":{"effort":"high"}}`:                          "high",
		`{"output_config":{"effort":"max"}}`:                       "max",
		`{"reasoning_effort":"low","reasoning":"otra forma"}`:      "low",
		`{"reasoning":{"effort":"Escribe un poema sobre el mar"}}`: nil,
		`{"temperature":0}`:                                        nil,
		`no es JSON`:                                               nil,
	} {
		if got, ok := clean(in); !ok || got != want {
			t.Errorf("%s: %v, %v", in, got, ok)
		}
	}
}

func TestRepoLosesItsCredentials(t *testing.T) {
	clean := repo("x")[0].clean
	for in, want := range map[string]any{
		"acme/proyecto": "acme/proyecto",
		"https://ana:secreto@github.com/Acme/Proyecto.git":    "github.com/Acme/Proyecto",
		"https://alias-trabajo/acme/proyecto":                 "alias-trabajo/acme/proyecto",
		"https://git.example.com:8443/a/b/c/?token=secreto#x": "git.example.com/a/b/c",
		"ssh://git@github.com:22/acme/proyecto.git":           "github.com/acme/proyecto",
		"git@github.com:acme/proyecto.git":                    "github.com/acme/proyecto",
		// Azure DevOps lleva el nombre del proyecto, con sus espacios y sus tildes.
		"https://acme@dev.azure.com/acme/Mi%20Proyecto/_git/repo":          "dev.azure.com/acme/Mi Proyecto/_git/repo",
		"https://dev.azure.com/acme/Migraci%C3%B3n%20(fase%202)/_git/repo": "dev.azure.com/acme/Migración (fase 2)/_git/repo",
		"git@ssh.dev.azure.com:v3/acme/Mi%20Proyecto/repo":                 "ssh.dev.azure.com/v3/acme/Mi%20Proyecto/repo",
		"ssh://git@git.example.com/~equipo/proyecto.git":                   "git.example.com/~equipo/proyecto",
		"git@git.example.com:/srv/acme/proyecto.git":                       "git.example.com/srv/acme/proyecto",
		// Carpetas de la persona, con forma de repositorio.
		"file://localhost/home/ana.garcia/cliente": nil,
		"file:///home/ana.garcia/cliente":          nil,
		"vscode://localhost/home/ana.garcia/x":     nil,
		"../ana.garcia/repo":                       nil,
		"./ana.garcia/repo":                        nil,
		"clientes/../ana.garcia":                   nil,
		"nota: hola/qué tal":                       nil,
		"/home/ana.garcia/cliente":                 nil,
		"C:/Users/ana.garcia/cliente":              nil,
		"ssh://git.example.com/a/../ana.garcia":    nil,
		"https://github.com/solo-una-parte":        nil,
		// Unas credenciales dentro de la ruta.
		"https://proxy.example.com/https://ana:secreto@github.com/a/b": nil,
		"ana:secreto@github.com/acme/proyecto":                         nil,
		"https://ana:secreto@":                                         nil,
		"proyecto":                                                     nil,
		`C:\Users\ana\repo`:                                            nil,
	} {
		if got, ok := clean(in); !ok || got != want {
			t.Errorf("%s: %v, %v", in, got, ok)
		}
	}
}

// El traductor da a lo guardado la forma de los repositorios de git: aquí no puede
// quedarse fuera uno que él reconocería, ni entrar uno que no.
func TestRepoAgreesWithGitctx(t *testing.T) {
	clean := repo("x")[0].clean
	for _, in := range []string{
		"https://github.com/Acme/Proyecto.git", "http://git.example.com:8080/a/b", "git://git.example.com/a/b/", "git+ssh://git@h.example/a/b", "ssh+git://git@h.example/a/b",
		"git@trabajo:Acme/Proyecto.git", "https://acme@dev.azure.com/acme/Mi%20Proyecto/_git/repo", "https://h.example/a/b.git/", "https://h.example/a/b/.git",
		"file:///tmp/x/y", "https://github.com/onlyowner", "/srv/git/repo.git", `C:\repos\x`, "C:/repos/x",
	} {
		want, err := gitctx.CanonicalRepo(context.Background(), in, nil)
		got, _ := clean(in)
		if s, _ := got.(string); strings.ToLower(s) != want || (err != nil) != (got == nil) {
			t.Errorf("%s: %v; gitctx says %q, %v", in, got, want, err)
		}
	}
}

func TestOpencode(t *testing.T) {
	got := filter(t, Raw{Signal: Span, Name: "SessionStep.attempt", Trace: "a1", Span: "b2", Attrs: map[string]any{
		"session.id": "s", "gen_ai.provider.name": "litellm", "gen_ai.request.model": "m", "gen_ai.usage.output_tokens": n("177"),
		"opencode.usage.cost_usd": n("0.00115495"), "effect.fiber.interrupted": true, "error.type": "RateLimit", "gen_ai.agent.name": "mi-agente",
	}})
	want := map[string]any{
		"session.id": "s", "gen_ai.provider.name": "litellm", "gen_ai.request.model": "m", "gen_ai.usage.output_tokens": n("177"),
		"opencode.usage.cost_usd": n("0.00115495"), "effect.fiber.interrupted": true, "error.type": true,
	}
	if got.Kind != journal.Call || !reflect.DeepEqual(got.Attrs, want) || len(got.Unknown) != 0 {
		t.Fatalf("call = %+v", got)
	}
	got = filter(t, Raw{Signal: Span, Name: "SessionCompaction.compact", Attrs: map[string]any{"session.id": "s", "compaction.background.failed": false, "compaction.background.wait_ms": n("0")}})
	if !reflect.DeepEqual(got.Attrs, map[string]any{"session.id": "s"}) || got.Unknown != nil {
		t.Fatalf("compaction = %+v", got)
	}
	for _, name := range []string{"LLM.compile", "SessionCompaction.background"} {
		if got = filter(t, Raw{Signal: Span, Name: name, Parent: "c3", Attrs: map[string]any{"session.id": "s"}}); got.Attrs["session.id"] != "s" || got.Parent != "c3" {
			t.Fatalf("%s = %+v", name, got)
		}
	}
	if l, ok := Filter(Tools(), Raw{Signal: Span, Name: "Session.prompt"}); ok {
		t.Fatalf("kept %+v", l)
	}
}

func TestUnknownAttributes(t *testing.T) {
	attrs := map[string]any{
		"event.name":       "api_request",
		"new.number":       n("37"),
		"new.double":       n("-1.5e3"),
		"new_token_count":  "37",
		"newCredits":       "1.5",
		"new_token_text":   "treinta y siete",
		"new_token_name":   "0x25",
		"prompt":           "12345",
		"new.flag":         true,
		"new.list":         []any{"texto"},
		"new.object":       nil,
		"not a name: hola": n("1"),
		// De la tabla, con otro tipo o demasiado largo: se tratan como desconocidos.
		"input_tokens": "muchos",
		"session.id":   strings.Repeat("a", maxText+1),
	}
	got := filter(t, Raw{Signal: Log, Attrs: attrs})
	want := map[string]*json.Number{
		"new.number": num("37"), "new.double": num("-1.5e3"), "new_token_count": num("37"), "newCredits": num("1.5"),
		"new_token_text": nil, "new_token_name": nil, "prompt": nil, "new.flag": nil, "new.list": nil, "new.object": nil,
		"input_tokens": nil, "session.id": nil,
	}
	if !reflect.DeepEqual(got.Unknown, want) || len(got.Attrs) != 0 {
		t.Fatalf("unknown = %v\nattrs = %v", got.Unknown, got.Attrs)
	}

	for i := range 2 * maxUnknown {
		attrs[fmt.Sprintf("many.%d", i)] = n("1")
	}
	if got := len(filter(t, Raw{Signal: Log, Attrs: attrs}).Unknown); got != maxUnknown {
		t.Fatalf("%d unknown attributes, want at most %d", got, maxUnknown)
	}
}

// Los ids son hexadecimales: otra cosa sería un texto.
func TestIDsAreNotText(t *testing.T) {
	got := filter(t, Raw{Signal: Span, Name: "LLM.compile", Trace: "un texto", Span: strings.Repeat("a", 33), Parent: ""})
	if got.Trace+got.Span+got.Parent != "" {
		t.Fatalf("ids = %+v", got)
	}
}

// El receptor usa este paquete, y una base bloqueada no puede pararlo.
func TestDoesNotDependOnTheDatabaseOrGit(t *testing.T) {
	for _, pkg := range []string{".", "../../receiver"} {
		out, err := exec.Command("go", "list", "-deps", pkg).CombinedOutput()
		if err != nil {
			t.Fatalf("go list: %v\n%s", err, out)
		}
		for _, bad := range []string{"cli/internal/statedb", "cli/internal/queue", "cli/internal/gitctx", "sqlite"} {
			if strings.Contains(string(out), bad) {
				t.Errorf("%s depends on %s", pkg, bad)
			}
		}
	}
}
