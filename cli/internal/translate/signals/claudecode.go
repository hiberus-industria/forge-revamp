package signals

import "github.com/hiberus-industria/forge/cli/internal/journal"

// claudeCode envía logs, y dice cuál es cada uno en event.name. De los que no
// cuentan uso se guarda su número de orden, para ver si falta alguno.
var claudeCode = Tool{
	Source: "claude_code",
	Hooks:  []string{"SessionStart", "CwdChanged", "SubagentStart"},
	Records: []Record{
		{
			Name: "api_request", Kind: journal.Call, Signal: Log, Match: attrIs("event.name", "api_request"),
			Attrs: attrs(
				texts("session.id", "request_id", "event.timestamp", "model", "speed", "effort", "agent_id", "request_status"),
				// Lo demás que trae puede ser el nombre de un agente de la persona.
				oneOf("query_source", "compact", "prompt_suggestion", "generate_session_title"),
				nums("event.sequence", "input_tokens", "output_tokens", "cache_read_tokens", "cache_creation_5m_tokens",
					"cache_creation_1h_tokens", "cost_usd", "duration_ms", "context_window_size"),
				// Si la llamada va por un intermediario: en VS Code, el de Copilot.
				flags("anthropic.custom_base_url"),
			),
		},
		{
			// Solo sale si la respuesta tiene texto.
			Name: "assistant_response", Kind: journal.Work, Signal: Log, Match: attrIs("event.name", "assistant_response"),
			Attrs: claudeEvent,
		},
		{
			NamedBy: "event.name", Kind: journal.Event, Signal: Log, Match: hasAttrs("event.name", "event.sequence"),
			Attrs: claudeEvent,
		},
	},
	Ignored: []string{
		"event.name", "user.id", "user.email", "user.account_uuid", "user.account_id", "organization.id", "terminal.type",
		"anthropic.provider", "anthropic.plan", "prompt.id", "canonical_model", "agent.name",
		"cache_creation_tokens", "cache_outcome", "cache_ttl", "cost_usd_micros", "ttft_ms",
	},
}

var claudeEvent = attrs(texts("session.id", "event.timestamp"), nums("event.sequence"))
