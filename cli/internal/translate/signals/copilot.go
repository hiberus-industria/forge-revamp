package signals

import "github.com/hiberus-industria/forge/cli/internal/journal"

// copilot son Copilot CLI y los agentes Copilot y Local de VS Code, que comparten
// spans. Los nombres propios del agente Local son los copilot_chat.* y
// cache_creation. Se reconocen por la operación: el nombre del span lleva detrás el
// modelo o el del agente, que puede ser de la persona, y no se guarda.
var copilot = Tool{
	Source: "copilot",
	Records: []Record{
		{
			Name: "chat", Kind: journal.Call, Signal: Span, Match: attrIs("gen_ai.operation.name", "chat"),
			Attrs: attrs(
				texts("gen_ai.conversation.id", "gen_ai.request.model", "gen_ai.provider.name", "gen_ai.request.reasoning.level",
					"github.copilot.initiator", "github.copilot.request.type", "copilot_chat.parent_chat_session_id"),
				nums("gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens", "gen_ai.usage.cache_read.input_tokens",
					"gen_ai.usage.cache_write.input_tokens", "gen_ai.usage.cache_creation.input_tokens",
					"github.copilot.nano_aiu", "copilot_chat.copilot_usage_nano_aiu"),
				startsWith("gen_ai.agent.name", "XtabProvider", "summarizeConversationHistory", "tool/runSubagent"),
				effort("copilot_chat.request.options"),
				// Con una clave de la persona, el servidor del modelo: puede ser interno.
				present("server.address"),
				// Una llamada que falló o se cortó no trae tokens, y no está mal formada.
				present("error.type"),
				oneOf("gen_ai.response.finish_reasons", "interrupted"),
			),
		},
		{
			Name: "invoke_agent", Kind: journal.Work, Signal: Span, Match: attrIs("gen_ai.operation.name", "invoke_agent"),
			Attrs: attrs(texts("gen_ai.conversation.id", "github.copilot.git.branch"), repo("github.copilot.git.repository")),
		},
	},
	Ignored: []string{
		"gen_ai.operation.name", "gen_ai.request.stream", "server.port", "gen_ai.conversation.compacted",
		"gen_ai.response.id", "gen_ai.response.model", "gen_ai.response.time_to_first_chunk", "gen_ai.usage.reasoning.output_tokens",
		"github.copilot.cost", "github.copilot.interaction_id", "github.copilot.server_duration", "github.copilot.turn_id",
	},
}
