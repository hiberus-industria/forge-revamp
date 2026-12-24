package signals

import (
	"regexp"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// copilot son Copilot CLI y los agentes Copilot y Local de VS Code, que comparten
// spans. Los nombres propios del agente Local son los copilot_chat.* y
// cache_creation. Se reconocen por la operación: el nombre del span lleva detrás el
// modelo o el del agente, que puede ser de la persona, y no se guarda.
var copilot = Tool{
	Source: "copilot",
	Hooks:  []string{"agentStop", "sessionEnd"},
	Records: []Record{
		{
			Name: "chat", Kind: journal.Call, Signal: Span, Match: attrIs("gen_ai.operation.name", "chat"),
			Attrs: attrs(
				texts("gen_ai.conversation.id", "gen_ai.request.model", "gen_ai.provider.name", "gen_ai.request.reasoning.level",
					"github.copilot.initiator", "github.copilot.request.type", "copilot_chat.parent_chat_session_id"),
				nums("gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens", "gen_ai.usage.cache_read.input_tokens",
					"gen_ai.usage.cache_write.input_tokens", "gen_ai.usage.cache_creation.input_tokens",
					"github.copilot.nano_aiu", "copilot_chat.copilot_usage_nano_aiu"),
				localRequest("gen_ai.agent.name", EditSuggestion, Compaction, Subagent, SearchSubagent, ExecutionSubagent),
				effort("copilot_chat.request.options"),
				// Con una clave de la persona, el servidor del modelo: puede ser interno.
				present("server.address"),
				// Una llamada que falló o se cortó no trae tokens, y no está mal formada.
				present("error.type"),
				oneOf("gen_ai.response.finish_reasons", "interrupted", "cancelled"),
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
		// Del agente Local.
		"gen_ai.request.max_tokens", "gen_ai.request.temperature", "gen_ai.request.top_p", "gen_ai.usage.reasoning_tokens",
		"copilot_chat.canceled", "copilot_chat.chat_session_id", "copilot_chat.debug_log_label", "copilot_chat.request.max_prompt_tokens",
		"copilot_chat.request.shape", "copilot_chat.server_request_id", "copilot_chat.session_id", "copilot_chat.time_to_first_token",
		// Con texto.
		"gen_ai.input.messages", "gen_ai.output.messages", "gen_ai.system_instructions", "gen_ai.tool.definitions",
		"copilot_chat.reasoning_content", "copilot_chat.user_request",
	},
}

// Peticiones del agente Local que Forge distingue: las llama así su extensión, a veces con
// algo detrás.
const (
	EditSuggestion    = "XtabProvider"
	Compaction        = "summarizeConversationHistory"
	Subagent          = "tool/runSubagent"
	SearchSubagent    = "searchSubagentTool"
	ExecutionSubagent = "executionSubagentTool"
)

// retry es lo que la extensión pone delante del nombre de una petición que repite.
var retry = regexp.MustCompile(`^(retry-(server-error-|error-)?)+`)

// localRequest es el nombre de una petición del agente Local, que puede ser el de un
// agente de la persona: solo se guarda si es uno de estos o empieza por él, y nunca lo que
// le siga.
func localRequest(name string, values ...string) []Attr {
	return known(name, values, func(s, value string) bool { return strings.HasPrefix(retry.ReplaceAllString(s, ""), value) })
}
