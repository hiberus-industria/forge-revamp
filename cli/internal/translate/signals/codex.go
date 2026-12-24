package signals

import (
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// codex envía los tokens en un log que no dice en qué traza va, y la carpeta en un
// span que no dice la conversación: se unen por el turno de codex.sampling.
var codex = Tool{
	Source: "codex",
	Records: []Record{
		{
			Name: "response.completed", Kind: journal.Call, Signal: Log, Match: codexCompleted,
			Attrs: attrs(
				texts("conversation.id", "event.timestamp", "app.version", "model", "originator", "model_reasoning_effort"),
				nums("input_token_count", "output_token_count", "cached_token_count", "cache_write_token_count"),
			),
		},
		{
			Name: "run_sampling_request", Kind: journal.Work, Signal: Span, Match: spanIs("run_sampling_request"),
			Attrs: attrs(texts("turn_id"), paths("cwd")),
		},
		{
			Name: "codex.sampling", Kind: journal.Event, Signal: Span, Match: spanIs("codex.sampling"),
			Attrs: texts("conversation.id", "turn.id"),
		},
		{
			// Contiene la hora de las llamadas de compactación.
			Name: "codex.compaction", Kind: journal.Event, Signal: Span, Match: spanIs("codex.compaction"),
			Attrs: texts("conversation.id", "turn.id"),
		},
	},
	Ignored: []string{
		"event.name", "event.kind", "user.email", "user.account_id", "auth_mode", "terminal.type", "slug",
		"service_tier", "duration_ms", "ttft_ms", "reasoning_token_count", "tool_token_count",
	},
}

// codexCompleted: cada llamada acabada deja dos registros iguales, y solo uno trae
// los tokens. Se reconoce por cualquier medida, no por output_token_count: así, si
// el fabricante cambia el nombre, el número queda apuntado.
func codexCompleted(r Raw) bool {
	if !attrIs("event.kind", "response.completed")(r) {
		return false
	}
	if name, _ := r.Attrs["event.name"].(string); !strings.HasPrefix(name, "codex.") {
		return false
	}
	for name := range r.Attrs {
		if measure.MatchString(name) {
			return true
		}
	}
	return false
}
