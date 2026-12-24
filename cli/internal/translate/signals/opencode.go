package signals

import "github.com/hiberus-industria/forge/cli/internal/journal"

// opencode envía unos mil spans por mensaje: solo interesan estos cinco.
var opencode = Tool{
	Source: "opencode",
	Records: []Record{
		{
			Name: "SessionStep.attempt", Kind: journal.Call, Signal: Span, Match: spanIs("SessionStep.attempt"),
			Attrs: attrs(
				texts("session.id", "gen_ai.provider.name", "gen_ai.request.model"),
				nums("gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens", "gen_ai.usage.cache_read.input_tokens",
					"gen_ai.usage.cache_creation.input_tokens", "opencode.usage.cost_usd"),
				// Un intento que falló o se cortó no trae tokens, y no está mal formado.
				present("error.type"),
				flags("effect.fiber.interrupted"),
			),
		},
		{
			// Dentro de una compactación, es lo que dice que gastó.
			Name: "LLM.compile", Kind: journal.Work, Signal: Span, Match: spanIs("LLM.compile"),
			Attrs: texts("session.id"),
		},
		{
			Name: "SessionCompaction.compact", Kind: journal.Event, Signal: Span, Match: spanIs("SessionCompaction.compact"),
			Attrs: texts("session.id"),
		},
		{
			Name: "SessionCompaction.background", Kind: journal.Event, Signal: Span, Match: spanIs("SessionCompaction.background"),
			Attrs: texts("session.id"),
		},
		{
			// Una sesión se ha movido a otra carpeta. No dice cuál.
			Name: "SessionMove.move", Kind: journal.Event, Signal: Span, Match: spanIs("SessionMove.move"),
		},
	},
	Ignored: []string{
		"gen_ai.agent.name", "gen_ai.response.finish_reasons", "opencode.llm.first_output_ms", "opencode.retry.attempt",
	},
}
