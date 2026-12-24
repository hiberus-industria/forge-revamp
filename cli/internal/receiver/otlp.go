package receiver

import (
	"encoding/json"
	"fmt"
	"strconv"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/translate/signals"
)

// Lo que se lee de OTLP en JSON. El cuerpo de un log, los eventos de un span y el
// mensaje de su estado llevan texto: nada de eso se decodifica.
type (
	otlpLogs struct {
		ResourceLogs []struct {
			Resource  otlpResource `json:"resource"`
			ScopeLogs []struct {
				LogRecords []struct {
					Time       otlpInt    `json:"timeUnixNano"`
					Observed   otlpInt    `json:"observedTimeUnixNano"`
					Attributes []otlpAttr `json:"attributes"`
				} `json:"logRecords"`
			} `json:"scopeLogs"`
		} `json:"resourceLogs"`
	}
	otlpTraces struct {
		ResourceSpans []struct {
			Resource   otlpResource `json:"resource"`
			ScopeSpans []struct {
				Spans []struct {
					Name       string     `json:"name"`
					Start      otlpInt    `json:"startTimeUnixNano"`
					End        otlpInt    `json:"endTimeUnixNano"`
					TraceID    string     `json:"traceId"`
					SpanID     string     `json:"spanId"`
					ParentID   string     `json:"parentSpanId"`
					Attributes []otlpAttr `json:"attributes"`
				} `json:"spans"`
			} `json:"scopeSpans"`
		} `json:"resourceSpans"`
	}
	otlpResource struct {
		Attributes []otlpAttr `json:"attributes"`
	}
	otlpAttr struct {
		Key   string    `json:"key"`
		Value otlpValue `json:"value"`
	}
	otlpValue struct {
		String *string         `json:"stringValue"`
		Bool   *bool           `json:"boolValue"`
		Int    json.RawMessage `json:"intValue"`
		Double json.RawMessage `json:"doubleValue"`
		Array  *struct {
			Values []otlpValue `json:"values"`
		} `json:"arrayValue"`
	}
)

// otlpInt es un entero de 64 bits: unas herramientas lo envían como número y
// otras como texto. Lo que no lo sea vale 0.
type otlpInt int64

// UnmarshalJSON implementa json.Unmarshaler.
func (n *otlpInt) UnmarshalJSON(b []byte) error {
	v, err := strconv.ParseInt(string(unquoted(b)), 10, 64)
	if err != nil {
		v = 0
	}
	*n = otlpInt(v)
	return nil
}

func (n otlpInt) time() time.Time {
	if n <= 0 {
		return time.Time{}
	}
	return time.Unix(0, int64(n)).UTC()
}

// unquoted quita las comillas de un número que llega como texto.
func unquoted(b []byte) []byte {
	if len(b) >= 2 && b[0] == '"' && b[len(b)-1] == '"' {
		return b[1 : len(b)-1]
	}
	return b
}

// decoded es el valor de un atributo como lo espera signals; nil si es de otro tipo.
func (v otlpValue) decoded() any {
	switch {
	case v.String != nil:
		return *v.String
	case v.Bool != nil:
		return *v.Bool
	case v.Int != nil:
		return json.Number(unquoted(v.Int))
	case v.Double != nil:
		return json.Number(unquoted(v.Double))
	case v.Array != nil:
		list := make([]any, len(v.Array.Values))
		for i, item := range v.Array.Values {
			list[i] = item.decoded()
		}
		return list
	}
	return nil
}

func attrMap(list []otlpAttr) map[string]any {
	out := make(map[string]any, len(list))
	for _, a := range list {
		out[a.Key] = a.Value.decoded()
	}
	return out
}

func decodeLogs(body []byte) ([]signals.Raw, error) {
	var in otlpLogs
	if err := json.Unmarshal(body, &in); err != nil {
		return nil, fmt.Errorf("decode logs: %w", err)
	}
	var out []signals.Raw
	for _, r := range in.ResourceLogs {
		res := attrMap(r.Resource.Attributes)
		for _, s := range r.ScopeLogs {
			for _, l := range s.LogRecords {
				start := l.Time.time()
				if start.IsZero() { // alguna herramienta la envía a 0
					start = l.Observed.time()
				}
				out = append(out, signals.Raw{
					Signal: signals.Log, Start: start, Res: res, Attrs: attrMap(l.Attributes),
				})
			}
		}
	}
	return out, nil
}

func decodeTraces(body []byte) ([]signals.Raw, error) {
	var in otlpTraces
	if err := json.Unmarshal(body, &in); err != nil {
		return nil, fmt.Errorf("decode traces: %w", err)
	}
	var out []signals.Raw
	for _, r := range in.ResourceSpans {
		res := attrMap(r.Resource.Attributes)
		for _, s := range r.ScopeSpans {
			for _, sp := range s.Spans {
				out = append(out, signals.Raw{
					Signal: signals.Span, Name: sp.Name, Trace: sp.TraceID, Span: sp.SpanID, Parent: sp.ParentID,
					Start: sp.Start.time(), End: sp.End.time(), Res: res, Attrs: attrMap(sp.Attributes),
				})
			}
		}
	}
	return out, nil
}
