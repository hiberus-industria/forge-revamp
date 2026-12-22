package codex

import (
	"encoding/json"
	"fmt"
	"math"

	"github.com/hiberus-industria/forge/cli/internal/event"
)

// Solo se materializan estos metadatos. En particular, nunca se decodifican
// mensajes, instrucciones, herramientas ni el historial de una compactación.
type header struct {
	ID           string  `json:"id"`
	Version      string  `json:"cli_version,omitempty"`
	Provider     string  `json:"model_provider"`
	Fork         string  `json:"forked_from_id,omitempty"`
	ThreadSource string  `json:"thread_source,omitempty"`
	Source       *source `json:"source,omitempty"`
}

type source struct {
	Subagent struct {
		Spawn struct {
			Parent string `json:"parent_thread_id,omitempty"`
		} `json:"thread_spawn"`
	} `json:"subagent"`
}

// source también puede ser una cadena que identifica la interfaz.
func (s *source) UnmarshalJSON(b []byte) error {
	if len(b) > 0 && b[0] == '"' {
		return nil
	}
	type object source
	if err := json.Unmarshal(b, (*object)(s)); err != nil {
		return fmt.Errorf("decode thread source: %w", err)
	}
	return nil
}

type turnContext struct {
	Turn   string `json:"turn_id"`
	CWD    string `json:"cwd,omitempty"`
	Model  string `json:"model,omitempty"`
	Effort string `json:"effort,omitempty"`
}

type signal struct {
	Type     string `json:"type"`
	Thread   string `json:"thread_id,omitempty"`
	Turn     string `json:"turn_id,omitempty"`
	Settings *struct {
		Provider string `json:"model_provider_id"`
	} `json:"thread_settings,omitempty"`
	Attribution *struct {
		Trigger string `json:"turn_trigger"`
	} `json:"turn_attribution,omitempty"`
}

type compaction struct {
	Response string `json:"compaction_response_id"`
}

type usage struct {
	Thread   string `json:"thread_id"`
	Turn     string `json:"turn_id"`
	Response string `json:"response_id"`
	Model    string `json:"model,omitempty"`
	Counts   counts `json:"usage"`
}

type counts struct {
	Input     *int `json:"input_tokens"`
	Cache     int  `json:"cached_input_tokens"`
	Write     int  `json:"cache_write_input_tokens"`
	Output    *int `json:"output_tokens"`
	Reasoning int  `json:"reasoning_output_tokens"`
	Total     *int `json:"total_tokens,omitempty"`
}

func (c counts) tokens() (event.Tokens, bool) {
	if c.Input == nil || c.Output == nil || c.Cache < 0 || c.Write < 0 || c.Reasoning < 0 ||
		*c.Input < c.Cache || c.Write > *c.Input-c.Cache || *c.Output < c.Reasoning ||
		*c.Input > math.MaxInt-*c.Output ||
		(c.Total != nil && *c.Total != *c.Input+*c.Output) {
		return event.Tokens{}, false
	}
	// Como en Copilot CLI, ambas cachés ya están incluidas en la entrada.
	// CacheWrite5M es la categoría de Forge para la escritura sin desglose.
	return event.Tokens{
		Input: *c.Input - c.Cache - c.Write, CacheRead: c.Cache, CacheWrite5M: c.Write,
		Output: *c.Output - c.Reasoning, Reasoning: c.Reasoning,
	}, true
}

type record struct {
	Type      string `json:"type"`
	Timestamp string `json:"timestamp,omitempty"`
	Payload   any    `json:"payload"`
}

// Seleccionar el tipo antes de decodificar evita que payload reciba un
// mapa arbitrario. Un payload nulo no es un registro válido.
func decode(line []byte) (record, bool) {
	var tag struct {
		Type string `json:"type"`
	}
	if json.Unmarshal(line, &tag) != nil {
		return record{}, false
	}
	var r record
	switch tag.Type {
	case "session_meta":
		r.Payload = &header{}
	case "turn_context":
		r.Payload = &turnContext{}
	case "token_usage_record":
		r.Payload = &usage{}
	case "compacted":
		r.Payload = &compaction{}
	case "event_msg":
		r.Payload = &signal{}
	default:
		return record{}, true
	}
	if json.Unmarshal(line, &r) != nil || r.Payload == nil {
		return record{Type: tag.Type}, false
	}
	if msg, ok := r.Payload.(*signal); ok {
		switch msg.Type {
		case "task_started", "task_complete", "turn_aborted", "thread_settings_applied":
		default:
			return record{}, true
		}
	}
	return r, true
}
