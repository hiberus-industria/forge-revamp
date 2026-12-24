package signals

import (
	"encoding/json"
	"maps"
	"regexp"
	"slices"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// maxUnknown son los atributos desconocidos que se apuntan de un registro.
const maxUnknown = 64

var (
	attrName  = regexp.MustCompile(`^[A-Za-z0-9_.\-/]{1,128}$`)
	eventName = regexp.MustCompile(`^[a-z0-9_.]{1,64}$`)
	hexID     = regexp.MustCompile(`^[0-9a-f]{1,32}$`)
	// measure es un nombre que habla de tokens, coste o créditos: solo entonces se
	// apunta un número que llega como texto. Un mensaje puede ser solo cifras.
	measure = regexp.MustCompile(`(?i)token|cost|credit|aiu`)
)

// Filter deja de una señal lo que admite la lista blanca. false = no se guarda.
func Filter(tools []Tool, r Raw) (journal.Line, bool) {
	for _, t := range tools {
		for _, rec := range t.Records {
			if rec.Signal == r.Signal && rec.Match(r) {
				return keep(t, rec, r), true
			}
		}
	}
	return journal.Line{}, false
}

func keep(t Tool, rec Record, r Raw) journal.Line {
	l := journal.Line{
		Kind: rec.Kind, Source: t.Source, Name: rec.Name, Start: r.Start, End: r.End,
		Trace: id(r.Trace), Span: id(r.Span), Parent: id(r.Parent),
	}
	if rec.NamedBy != "" {
		l.Name = "other"
		if n, _ := r.Attrs[rec.NamedBy].(string); eventName.MatchString(n) {
			l.Name = n
		}
	}
	l.Res, _ = whitelisted(resource, r.Res)
	var rest map[string]any
	l.Attrs, rest = whitelisted(rec.Attrs, r.Attrs)
	if rec.Kind == journal.Call {
		l.Unknown = unknown(rest, t.Ignored)
	}
	return l
}

// id deja un identificador de OpenTelemetry solo si lo es: nunca otro texto.
func id(s string) string {
	if s = strings.ToLower(s); hexID.MatchString(s) {
		return s
	}
	return ""
}

// whitelisted separa los atributos de la tabla de los demás.
func whitelisted(table []Attr, in map[string]any) (kept, rest map[string]any) {
	kept, rest = map[string]any{}, maps.Clone(in)
	for _, a := range table {
		v, ok := in[a.Name]
		if !ok {
			continue
		}
		if v, ok = a.clean(v); !ok {
			continue
		}
		delete(rest, a.Name)
		if v != nil {
			kept[a.Name] = v
		}
	}
	return kept, rest
}

// unknown apunta los atributos que la tabla no conoce, para que se vea que el
// fabricante ha cambiado algo: el nombre y, si es un número, su valor.
func unknown(rest map[string]any, ignored []string) map[string]*json.Number {
	out := map[string]*json.Number{}
	for _, name := range slices.Sorted(maps.Keys(rest)) {
		if len(out) == maxUnknown {
			break
		}
		if !attrName.MatchString(name) || slices.Contains(ignored, name) {
			continue
		}
		out[name] = nil
		n, ok := rest[name].(json.Number)
		if s, text := rest[name].(string); text && measure.MatchString(name) {
			n, ok = json.Number(s), true
		}
		if ok && isNumber(string(n)) {
			out[name] = &n
		}
	}
	return out
}
