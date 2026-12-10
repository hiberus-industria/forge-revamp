package copilotvscode

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"
)

// line es una línea del fichero: solo las claves de la lista blanca. Los
// atributos que no están en attrs (texto de errores, hook_command, la
// predicción de request.options…) no se decodifican.
type line struct {
	TraceID    string    `json:"traceId"`
	SpanID     string    `json:"spanId"`
	Name       *string   `json:"name"`
	Parent     *spanRef  `json:"parentSpanContext"`
	StartTime  hrTime    `json:"startTime"`
	EndTime    hrTime    `json:"endTime"`
	Attributes attrs     `json:"attributes"`
	Resource   *resource `json:"resource"`
	HrTime     presence  `json:"hrTime"`       // log
	Metrics    presence  `json:"scopeMetrics"` // métrica
}

type spanRef struct {
	SpanID string `json:"spanId"`
}

// attrs son los únicos atributos que se leen (04 § Copilot en VS Code).
type attrs struct {
	Operation      string       `json:"gen_ai.operation.name"`
	ResponseModel  string       `json:"gen_ai.response.model"`
	RequestModel   string       `json:"gen_ai.request.model"`
	AgentName      string       `json:"gen_ai.agent.name"`
	Input          *json.Number `json:"gen_ai.usage.input_tokens"`
	Output         *json.Number `json:"gen_ai.usage.output_tokens"`
	CacheRead      *json.Number `json:"gen_ai.usage.cache_read.input_tokens"`
	NanoAIU        *json.Number `json:"copilot_chat.copilot_usage_nano_aiu"`
	MaxPrompt      *json.Number `json:"copilot_chat.request.max_prompt_tokens"`
	ChatSession    string       `json:"copilot_chat.chat_session_id"`
	ParentSession  string       `json:"copilot_chat.parent_chat_session_id"`
	RequestOptions effortOption `json:"copilot_chat.request.options"`
	Branch         string       `json:"github.copilot.git.branch"`
}

// effortOption lee de copilot_chat.request.options (un JSON en una cadena)
// solo reasoning_effort y reasoning.effort. El resto (p. ej. prediction, que
// lleva código) no se decodifica ni se guarda.
type effortOption struct {
	Effort string
}

func (e *effortOption) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err != nil || s == "" {
		return nil //nolint:nilerr // un tipo inesperado aquí no invalida la llamada: effort queda nulo
	}
	var o struct {
		ReasoningEffort string `json:"reasoning_effort"`
		Reasoning       *struct {
			Effort string `json:"effort"`
		} `json:"reasoning"`
	}
	if json.Unmarshal([]byte(s), &o) != nil {
		return nil
	}
	e.Effort = o.ReasoningEffort
	if e.Effort == "" && o.Reasoning != nil {
		e.Effort = o.Reasoning.Effort
	}
	return nil
}

// resource: service.name y service.version, como mapa (attributes, 0.78) o
// como lista de pares (_rawAttributes, 0.77).
type resource struct {
	Service string
	Version string
}

func (r *resource) UnmarshalJSON(b []byte) error {
	var raw struct {
		Attributes map[string]json.RawMessage `json:"attributes"`
		Raw        [][]json.RawMessage        `json:"_rawAttributes"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return nil //nolint:nilerr // el resource no es obligatorio
	}
	get := func(k string) string {
		v, ok := raw.Attributes[k]
		if !ok {
			for _, p := range raw.Raw {
				var key string
				if len(p) == 2 && json.Unmarshal(p[0], &key) == nil && key == k {
					v = p[1]
				}
			}
		}
		var s string
		_ = json.Unmarshal(v, &s)
		return s
	}
	r.Service, r.Version = get("service.name"), get("service.version")
	return nil
}

// presence solo registra que la clave existe, sin decodificar su valor.
type presence bool

func (p *presence) UnmarshalJSON([]byte) error { *p = true; return nil }

// hrTime es [segundos, nanosegundos].
type hrTime struct {
	T  time.Time
	OK bool
}

func (h *hrTime) UnmarshalJSON(b []byte) error {
	var v []float64
	if err := json.Unmarshal(b, &v); err != nil || len(v) != 2 || v[0] <= 0 {
		return nil //nolint:nilerr // sin hora válida: lo trata quien la usa
	}
	h.T, h.OK = time.Unix(int64(v[0]), int64(v[1])).UTC(), true
	return nil
}

type lineKind int

const (
	kindOther   lineKind = iota // span de otro tipo, log o métrica: se ignora
	kindBad                     // ni span, ni log, ni métrica
	kindChat                    // span chat: una llamada al modelo
	kindInvoke                  // span invoke_agent
	kindBadJSON                 // no es JSON
)

// parseLine decodifica una línea y la clasifica.
func parseLine(b []byte) (line, lineKind) {
	var l line
	if err := json.Unmarshal(b, &l); err != nil {
		return l, kindBadJSON
	}
	isSpan := l.TraceID != "" && l.SpanID != "" && l.Name != nil
	switch {
	case isSpan && isChat(*l.Name, l.Attributes.Operation):
		return l, kindChat
	case isSpan && (*l.Name == "invoke_agent" || strings.HasPrefix(*l.Name, "invoke_agent ")):
		return l, kindInvoke
	case isSpan, bool(l.HrTime), bool(l.Metrics):
		return l, kindOther
	}
	return l, kindBad
}

func isChat(name, op string) bool {
	return name == "chat" || strings.HasPrefix(name, "chat ") || (op == "chat" && !strings.HasPrefix(name, "invoke_agent"))
}

// usageMarker y nesMarker: Activity busca líneas de span con atributos
// gen_ai.* que no sean de sugerencias de edición (NES), sin decodificarlas.
var (
	usageMarker = []byte(`"gen_ai.`)
	spanMarker  = []byte(`"spanId"`)
	nesMarker   = []byte(`"XtabProvider"`)
)

func isUsageSpanLine(b []byte) bool {
	return bytes.Contains(b, spanMarker) && bytes.Contains(b, usageMarker) && !bytes.Contains(b, nesMarker)
}

var errNotInt = errors.New("not an integer")

// intOf pasa un número JSON a entero (nil → 0, false).
func intOf(n *json.Number) (int64, bool, error) {
	if n == nil {
		return 0, false, nil
	}
	f, err := n.Float64()
	if err != nil {
		return 0, true, fmt.Errorf("parse number: %w", err)
	}
	if f != math.Trunc(f) || math.IsInf(f, 0) {
		return 0, true, errNotInt
	}
	return int64(f), true, nil
}
