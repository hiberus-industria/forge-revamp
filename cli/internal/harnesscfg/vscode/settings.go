package vscode

import (
	"bytes"
	"encoding/json"
	"fmt"
	"reflect"
	"strings"

	"github.com/tailscale/hujson"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// setting es una clave con el valor que deja Forge.
type setting struct {
	key   string
	value hujson.Literal
}

// wanted son los settings de Forge, en el orden en que se añaden.
func wanted(outfile string) []setting {
	return []setting{
		{KeyEnabled, hujson.Bool(true)},
		{KeyExporterType, hujson.String("file")},
		{KeyOutfile, hujson.String(outfile)},
		{KeyCaptureContent, hujson.Bool(false)},
	}
}

// utf8BOM lo pueden llevar los settings guardados por otros editores.
var utf8BOM = []byte{0xEF, 0xBB, 0xBF}

// ApplySettings deja en los settings de usuario de VS Code (path) el
// exportador OTEL a fichero hacia outfile, sin contenido. Conserva
// comentarios, comas finales, orden y formato; solo cambia los valores que
// difieren y añade las claves que faltan al final del objeto. Sin cambios no
// escribe (changed = false). Un JSONC inválido es un error y no se toca.
func ApplySettings(path, outfile string) (changed bool, err error) {
	t, err := textfile.Load(path, 0o644)
	if err != nil {
		return false, err
	}
	bom, src := splitBOM(t.Data)
	v, err := parseSettings(src)
	if err != nil {
		return false, fmt.Errorf("parse VS Code settings %s: %w", t.Path, err)
	}
	obj, ok := v.Value.(*hujson.Object)
	if !ok {
		return false, fmt.Errorf("VS Code settings %s: top-level value is not an object", t.Path)
	}
	newline := "\n"
	if bytes.Contains(src, []byte("\r\n")) {
		newline = "\r\n"
	}
	for _, s := range wanted(outfile) {
		changed = setMember(obj, s, newline) || changed
	}
	if !changed {
		return false, nil
	}
	return true, t.Save(append(bom, v.Pack()...))
}

// CheckSettings compara los settings de usuario (path) con los de Forge. Un
// fichero ausente da todas las claves como Missing.
func CheckSettings(path, outfile string) (Status, error) {
	t, err := textfile.Load(path, 0o644)
	if err != nil {
		return Status{}, err
	}
	_, src := splitBOM(t.Data)
	v, err := parseSettings(src)
	if err != nil {
		return Status{}, fmt.Errorf("parse VS Code settings %s: %w", t.Path, err)
	}
	obj, ok := v.Value.(*hujson.Object)
	if !ok {
		return Status{}, fmt.Errorf("VS Code settings %s: top-level value is not an object", t.Path)
	}
	var st Status
	for _, s := range wanted(outfile) {
		cur, found := lastValue(obj, s.key)
		switch {
		case !found:
			st.Missing = append(st.Missing, s.key)
		case !sameJSON(cur, s.value):
			st.Different = append(st.Different, s.key)
		}
	}
	if cur, found := lastValue(obj, KeyAgentHostEnabled); found && sameJSON(cur, hujson.Bool(true)) {
		st.Forbidden = append(st.Forbidden, KeyAgentHostEnabled)
	}
	if cur, found := lastValue(obj, KeyDisableAIFeatures); found && sameJSON(cur, hujson.Bool(true)) {
		st.AIDisabled = true
	}
	return st, nil
}

func splitBOM(data []byte) (bom, rest []byte) {
	if bytes.HasPrefix(data, utf8BOM) {
		return utf8BOM, data[len(utf8BOM):]
	}
	return nil, data
}

// parseSettings parsea el JSONC; vacío (o solo espacios) = objeto vacío.
func parseSettings(src []byte) (hujson.Value, error) {
	if len(bytes.TrimSpace(src)) == 0 {
		src = []byte("{}\n")
	}
	v, err := hujson.Parse(src)
	if err != nil {
		return hujson.Value{}, fmt.Errorf("invalid JSONC: %w", err)
	}
	return v, nil
}

// setMember pone s en obj. Si la clave existe (también repetida: VS Code
// usa la última), cambia solo el valor y conserva comentarios y espacios; si
// no, la añade al final con el sangrado del resto. Devuelve si cambió algo.
func setMember(obj *hujson.Object, s setting, newline string) bool {
	found, changed := false, false
	for i := range obj.Members {
		m := &obj.Members[i]
		if memberName(m) != s.key {
			continue
		}
		found = true
		if !sameJSON(m.Value.Value, s.value) {
			m.Value.Value = s.value
			changed = true
		}
	}
	if found {
		return changed
	}
	appendMember(obj, s, newline)
	return true
}

// appendMember añade s al final de obj imitando el formato del fichero: el
// sangrado del primer miembro (4 espacios, como VS Code, si no hay), la coma
// final si la había y el salto de línea antes de '}'.
func appendMember(obj *hujson.Object, s setting, newline string) {
	indent := "    "
	trailingComma := false
	if n := len(obj.Members); n > 0 {
		first := string(obj.Members[0].Name.BeforeExtra)
		if i := strings.LastIndex(first, "\n"); i >= 0 {
			indent = first[i+1:]
		}
		last := &obj.Members[n-1]
		trailingComma = last.Value.AfterExtra != nil
		if !trailingComma {
			// Deja de ser el último: su coma se emite igual (Extra vacío).
			last.Value.AfterExtra = hujson.Extra{}
		}
	}
	// Lo que hay antes de '}' en la misma línea que el último miembro (p. ej.
	// "// comentario" tras su coma) es de ese miembro: se queda delante del
	// nuevo. El resto (comentarios en su línea, salto antes de '}') sigue al
	// final.
	head, tail := splitFirstLine(string(obj.AfterExtra))
	if strings.TrimSpace(head) == "" {
		head = ""
	}
	if tail == "" {
		tail = newline
	}
	m := hujson.ObjectMember{
		Name:  hujson.Value{BeforeExtra: hujson.Extra(head + newline + indent), Value: hujson.String(s.key)},
		Value: hujson.Value{BeforeExtra: hujson.Extra(" "), Value: s.value},
	}
	if trailingComma {
		m.Value.AfterExtra = hujson.Extra{}
	}
	obj.Members = append(obj.Members, m)
	obj.AfterExtra = hujson.Extra(tail)
}

// splitFirstLine parte s en lo anterior al primer salto de línea y el resto
// (que empieza por "\n" o "\r\n"); sin salto, tail = "".
func splitFirstLine(s string) (head, tail string) {
	i := strings.IndexByte(s, '\n')
	if i < 0 {
		return s, ""
	}
	if i > 0 && s[i-1] == '\r' {
		i--
	}
	return s[:i], s[i:]
}

func memberName(m *hujson.ObjectMember) string {
	lit, ok := m.Name.Value.(hujson.Literal)
	if !ok {
		return ""
	}
	return lit.String()
}

// lastValue es el valor efectivo de key (el último si se repite).
func lastValue(obj *hujson.Object, key string) (hujson.ValueTrimmed, bool) {
	var out hujson.ValueTrimmed
	found := false
	for i := range obj.Members {
		if memberName(&obj.Members[i]) == key {
			out, found = obj.Members[i].Value.Value, true
		}
	}
	return out, found
}

// sameJSON compara por valor JSON, no por bytes ("a" y "a" son iguales).
func sameJSON(cur hujson.ValueTrimmed, want hujson.Literal) bool {
	lit, ok := cur.(hujson.Literal)
	if !ok {
		return false // objeto o array: no es el valor de Forge
	}
	var a, b any
	if json.Unmarshal(lit, &a) != nil || json.Unmarshal(want, &b) != nil {
		return false
	}
	return reflect.DeepEqual(a, b)
}
