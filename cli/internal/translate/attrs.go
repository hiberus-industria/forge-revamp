package translate

import (
	"encoding/json"
	"strconv"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/journal"
	"github.com/hiberus-industria/forge/cli/internal/translate/signals"
)

// Motivos por los que un registro no se puede traducir. Se suman a los de las
// comprobaciones comunes (collect.Check).
const (
	malformedKey    = "missing_key"         // le falta algo de lo que forma su clave
	malformedTokens = "missing_tokens"      // no trae la entrada o la salida
	malformedTime   = "missing_time"        // no dice cuándo fue
	malformedCache  = "cache_exceeds_input" // más caché que la entrada que la incluye
)

// vscodeNamespace es el service.namespace de lo que corre en VS Code.
const vscodeNamespace = "vscode.agent-host"

// text es un atributo de texto; vacío si no está.
func text(m map[string]any, name string) string {
	switch v := m[name].(type) {
	case string:
		return v
	case json.Number:
		return v.String()
	}
	return ""
}

// integer es un atributo entero, que llega como número o como texto; false si no está
// o no lo es.
func integer(m map[string]any, name string) (int, bool) {
	s := text(m, name)
	if n, err := strconv.Atoi(s); err == nil {
		return n, true
	}
	f, err := strconv.ParseFloat(s, 64)
	n := int(f)
	return n, err == nil && float64(n) == f
}

// positive es un entero opcional: sin él, o si no es mayor que cero, nulo.
func positive(m map[string]any, name string) *int {
	if n, ok := integer(m, name); ok && n > 0 {
		return &n
	}
	return nil
}

// eventTime es la hora de un log, que va en un atributo: la del registro puede llegar
// a cero.
func eventTime(l journal.Line) (time.Time, bool) {
	t, err := time.Parse(time.RFC3339Nano, text(l.Attrs, "event.timestamp"))
	return t.UTC(), err == nil
}

// signalTime es la hora de cualquier registro: la que trae o, si no, la de recepción.
func signalTime(l journal.Line) time.Time {
	if t, ok := eventTime(l); ok {
		return t
	}
	for _, t := range []time.Time{l.End, l.Start} {
		if !t.IsZero() {
			return t
		}
	}
	return l.At
}

// optional es un texto que puede faltar.
func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// effort es el nivel de esfuerzo, si es uno de los del contrato.
func effort(s string) *event.UsageEventEffort {
	switch s {
	case "low", "medium", "high", "max":
		return event.NewEffort(s)
	}
	return nil
}

// noticed es la carpeta de un aviso de un hook.
func noticed(l journal.Line) Folder {
	return Folder{
		Session: text(l.Attrs, signals.NoticeSession), Agent: text(l.Attrs, signals.NoticeAgent),
		At: l.Start, Path: text(l.Attrs, signals.NoticeFolder),
	}
}

// lastBefore es la última carpeta que cumple ok y empieza en t o antes.
func lastBefore(folders []Folder, t time.Time, ok func(Folder) bool) (Folder, bool) {
	for i := len(folders) - 1; i >= 0; i-- {
		if f := folders[i]; !f.At.After(t) && ok(f) {
			return f, true
		}
	}
	return Folder{}, false
}
