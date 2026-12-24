// Package jsonc cambia claves sueltas de un fichero JSON de la persona, con comentarios
// y comas finales o sin ellos: lo demás se queda como está, con su sangrado, sus saltos
// de línea y su BOM. En un JSON estricto no añade nada que deje de serlo.
package jsonc

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/tailscale/hujson"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

var utf8BOM = []byte{0xEF, 0xBB, 0xBF}

// ErrShape es que una clave tiene un valor de otro tipo, y no se puede escribir dentro.
var ErrShape = errors.New("unexpected type")

// position saca la línea del texto de un error de lectura, que es donde la dice.
var position = regexp.MustCompile(`line (\d+), column \d+`)

// Doc es un fichero ya leído. Una ruta (path) son claves de objeto (string) y posiciones
// de lista (int). De una clave repetida cuenta la última, como para quien lo lee.
type Doc struct {
	bom     []byte
	root    hujson.Value
	newline string
	unit    string
}

// Parse lee un fichero, que tiene que ser un objeto. Vacío vale como {}.
func Parse(data []byte) (*Doc, error) {
	d := &Doc{newline: "\n", unit: "  "}
	if rest, ok := bytes.CutPrefix(data, utf8BOM); ok {
		d.bom, data = utf8BOM, rest
	}
	if bytes.Contains(data, []byte("\r\n")) {
		d.newline = "\r\n"
	}
	if len(bytes.TrimSpace(data)) == 0 {
		data = []byte("{}" + d.newline)
	}
	var err error
	if d.root, err = hujson.Parse(bytes.Clone(data)); err != nil {
		syntax := &textfile.SyntaxError{Format: "JSON"}
		if m := position.FindStringSubmatch(err.Error()); m != nil {
			syntax.Line, _ = strconv.Atoi(m[1])
		}
		return nil, syntax
	}
	if _, ok := d.root.Value.(*hujson.Object); !ok {
		return nil, fmt.Errorf("top-level value: %w", ErrShape)
	}
	if indent, ok := indentOf(items(d.root.Value)); ok && indent != "" {
		d.unit = indent
	}
	return d, nil
}

// Checked es el fichero para guardarlo, ya releído: se tiene que entender y decir lo mismo.
func (d *Doc) Checked() ([]byte, error) {
	out := d.Bytes()
	if again, err := Parse(out); err != nil || !slices.Equal(tokens(nil, again.root), tokens(nil, d.root)) {
		return nil, errors.New("result cannot be read back")
	}
	return out, nil
}

// Indent fija el sangrado de un fichero que aún no tiene ninguno.
func (d *Doc) Indent(unit string) {
	if len(items(d.root.Value)) == 0 {
		d.unit = unit
	}
}

// Bytes es el fichero. Sin cambios, los mismos bytes que se leyeron.
func (d *Doc) Bytes() []byte { return append(bytes.Clone(d.bom), d.root.Pack()...) }

// Strict dice si es JSON sin comentarios ni comas finales.
func (d *Doc) Strict() bool { return d.root.IsStandard() }

// Get es el valor de path, como lo da encoding/json.
func (d *Doc) Get(path ...any) (any, bool) {
	v := d.find(path)
	if v == nil {
		return nil, false
	}
	std, err := hujson.Minimize(v.Pack())
	if err != nil {
		return nil, false
	}
	var out any
	return out, json.Unmarshal(std, &out) == nil
}

// Text es el valor de path si es un texto; si no, "".
func (d *Doc) Text(path ...any) string {
	v, _ := d.Get(path...)
	s, _ := v.(string)
	return s
}

// Len son los elementos de la lista o del objeto de path.
func (d *Doc) Len(path ...any) int {
	if v := d.find(path); v != nil {
		return len(items(v.Value))
	}
	return 0
}

// Set pone value en path. Crea los objetos y las listas que falten; la posición que sigue
// a la última de una lista añade un elemento.
func (d *Doc) Set(value any, path ...any) error {
	cur := &d.root
	for depth, step := range path {
		next := child(cur.Value, step)
		if next == nil {
			for i := len(path) - 1; i > depth; i-- { // de dentro a fuera
				if key, ok := path[i].(string); ok {
					value = map[string]any{key: value}
				} else {
					value = []any{value}
				}
			}
			return d.add(cur, step, value, depth)
		}
		cur = next
	}
	parsed, err := d.encode(value, len(path))
	if err != nil {
		return err
	}
	cur.Value = parsed
	return nil
}

// Delete quita path. Los comentarios que tuviera delante, en líneas anteriores, se quedan.
func (d *Doc) Delete(path ...any) {
	last := len(path) - 1
	parent := d.find(path[:last])
	if parent == nil {
		return
	}
	if i := index(parent.Value, path[last]); i >= 0 {
		remove(parent.Value, i)
	}
}

// Restore deja en path lo que tiene from, con su forma, o nada si no lo tiene. Con él se
// van los objetos y las listas que queden vacíos y from no tenga.
func (d *Doc) Restore(from *Doc, path ...any) {
	if old := from.find(path); old != nil {
		if cur := d.find(path); cur != nil {
			cur.Value = old.Clone().Value
		}
		return
	}
	d.Delete(path...)
	d.Prune(from, path[:len(path)-1]...)
}

// Prune quita path si está vacío y from no lo tiene, y así con lo que lo contiene.
func (d *Doc) Prune(from *Doc, path ...any) {
	for ; len(path) > 0; path = path[:len(path)-1] {
		if v := d.find(path); v == nil || len(items(v.Value)) > 0 || from.find(path) != nil {
			return
		}
		d.Delete(path...)
	}
}

// Same dice si dos ficheros tienen lo mismo, en el mismo orden y con los mismos
// comentarios, aunque cambien los espacios o las comas finales.
func Same(a, b []byte) bool {
	da, err := Parse(a)
	if err != nil {
		return false
	}
	db, err := Parse(b)
	if err != nil {
		return false
	}
	return slices.Equal(tokens(nil, da.root), tokens(nil, db.root))
}

// Empty dice si un fichero no tiene ninguna clave ni comentario.
func Empty(data []byte) bool { return Same(data, nil) }

// Format compara ficheros JSON.
var Format = textfile.Format{Same: Same, Empty: Empty}

func tokens(out []string, v hujson.Value) []string {
	out = comments(out, v.BeforeExtra)
	switch c := v.Value.(type) {
	case hujson.Literal:
		out = append(out, string(c))
	case *hujson.Object:
		out = append(out, "{")
		for _, m := range c.Members {
			out = tokens(tokens(out, m.Name), m.Value)
		}
		out = append(comments(out, c.AfterExtra), "}")
	case *hujson.Array:
		out = append(out, "[")
		for _, e := range c.Elements {
			out = tokens(out, e)
		}
		out = append(comments(out, c.AfterExtra), "]")
	}
	return comments(out, v.AfterExtra)
}

func comments(out []string, e hujson.Extra) []string {
	if s := strings.TrimSpace(string(e)); s != "" {
		out = append(out, s)
	}
	return out
}

// item es un miembro de un objeto o un elemento de una lista: lo que lleva delante
// (espacios y comentarios) y su valor.
type item struct {
	before *hujson.Extra
	value  *hujson.Value
}

func items(v hujson.ValueTrimmed) []item {
	var out []item
	switch c := v.(type) {
	case *hujson.Object:
		for i := range c.Members {
			out = append(out, item{&c.Members[i].Name.BeforeExtra, &c.Members[i].Value})
		}
	case *hujson.Array:
		for i := range c.Elements {
			out = append(out, item{&c.Elements[i].BeforeExtra, &c.Elements[i]})
		}
	}
	return out
}

func index(v hujson.ValueTrimmed, step any) int {
	switch s := step.(type) {
	case string:
		if o, ok := v.(*hujson.Object); ok {
			for i := len(o.Members) - 1; i >= 0; i-- {
				if name, ok := o.Members[i].Name.Value.(hujson.Literal); ok && name.String() == s {
					return i
				}
			}
		}
	case int:
		if a, ok := v.(*hujson.Array); ok && s < len(a.Elements) {
			return s
		}
	}
	return -1
}

func child(v hujson.ValueTrimmed, step any) *hujson.Value {
	if i := index(v, step); i >= 0 {
		return items(v)[i].value
	}
	return nil
}

func (d *Doc) find(path []any) *hujson.Value {
	cur := &d.root
	for _, step := range path {
		if cur = child(cur.Value, step); cur == nil {
			return nil
		}
	}
	return cur
}

// encode es value en JSON, con el sangrado que toca a esa profundidad.
func (d *Doc) encode(value any, depth int) (hujson.ValueTrimmed, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent(strings.Repeat(d.unit, depth), d.unit)
	if err := enc.Encode(value); err != nil {
		return nil, fmt.Errorf("encode setting: %w", err)
	}
	text := bytes.ReplaceAll(bytes.TrimSpace(buf.Bytes()), []byte("\n"), []byte(d.newline))
	v, err := hujson.Parse(text)
	if err != nil {
		return nil, fmt.Errorf("encode setting: %w", err)
	}
	return v.Value, nil
}

// add pone value al final de parent, que está a esa profundidad.
func (d *Doc) add(parent *hujson.Value, step, value any, depth int) error {
	parsed, err := d.encode(value, depth+1)
	if err != nil {
		return err
	}
	switch c := parent.Value.(type) {
	case *hujson.Object:
		key, ok := step.(string)
		if !ok {
			return fmt.Errorf("%v: %w", step, ErrShape)
		}
		before, after := d.room(c, &c.AfterExtra, depth)
		c.Members = append(c.Members, hujson.ObjectMember{
			Name:  hujson.Value{BeforeExtra: before, Value: hujson.String(key)},
			Value: hujson.Value{BeforeExtra: hujson.Extra(" "), Value: parsed, AfterExtra: after},
		})
	case *hujson.Array:
		if _, ok := step.(int); !ok {
			return fmt.Errorf("%v: %w", step, ErrShape)
		}
		before, after := d.room(c, &c.AfterExtra, depth)
		c.Elements = append(c.Elements, hujson.Value{BeforeExtra: before, Value: parsed, AfterExtra: after})
	default:
		return fmt.Errorf("%v: %w", step, ErrShape)
	}
	return nil
}

// room hace sitio para uno más al final de un objeto o una lista. Devuelve lo que va
// delante del nuevo y, si el último tenía coma final, lo que va detrás.
func (d *Doc) room(c hujson.ValueTrimmed, end *hujson.Extra, depth int) (before, after hujson.Extra) {
	all := items(c)
	indent, ok := indentOf(all)
	if !ok {
		indent = strings.Repeat(d.unit, depth+1)
	}
	if n := len(all); n > 0 {
		last := all[n-1].value
		if last.AfterExtra != nil {
			after = hujson.Extra{}
		} else {
			last.AfterExtra = hujson.Extra{} // con otro detrás, lleva coma
		}
	}
	// Lo que hay en la línea del último es suyo (un comentario): va delante del nuevo.
	// Lo de después sigue al final.
	lines := splitLines(string(*end))
	head := strings.TrimRight(lines[0], "\r\n")
	tail := string(*end)[len(head):]
	if strings.TrimSpace(head) == "" {
		head = ""
	}
	if tail == "" {
		tail = d.newline + strings.Repeat(d.unit, depth)
	}
	*end = hujson.Extra(tail)
	return hujson.Extra(head + d.newline + indent), after
}

// remove quita el elemento i: si era el último, el nuevo último hereda su coma final, o su
// falta. Los comentarios que tuviera delante, en otras líneas, pasan al siguiente.
func remove(c hujson.ValueTrimmed, i int) {
	all := items(c)
	gone, last := all[i], i == len(all)-1
	kept := string(*gone.before)
	if lines := splitLines(kept); strings.TrimSpace(lines[len(lines)-1]) == "" {
		kept = strings.TrimSuffix(strings.TrimSuffix(strings.Join(lines[:len(lines)-1], ""), "\n"), "\r")
	}
	if strings.TrimSpace(kept) == "" {
		kept = ""
	}
	trailing := gone.value.AfterExtra
	var end *hujson.Extra
	switch c := c.(type) {
	case *hujson.Object:
		c.Members, end = slices.Delete(c.Members, i, i+1), &c.AfterExtra
	case *hujson.Array:
		c.Elements, end = slices.Delete(c.Elements, i, i+1), &c.AfterExtra
	}
	all = items(c)
	switch {
	case !last:
		*all[i].before = append(hujson.Extra(kept), *all[i].before...)
	default:
		*end = append(hujson.Extra(kept), *end...)
		if len(all) > 0 {
			switch v := all[len(all)-1].value; {
			case trailing == nil:
				*end = slices.Concat(v.AfterExtra, *end) // un comentario antes de su coma
				v.AfterExtra = nil
			case v.AfterExtra == nil:
				v.AfterExtra = hujson.Extra{}
			}
		} else if strings.TrimSpace(string(*end)) == "" {
			*end = nil
		}
	}
}

// indentOf es el sangrado del primero, si va en su propia línea.
func indentOf(all []item) (string, bool) {
	if len(all) == 0 {
		return "", false
	}
	lines := splitLines(string(*all[0].before))
	indent := lines[len(lines)-1]
	return indent, len(lines) > 1 && strings.TrimSpace(indent) == ""
}

// splitLines parte espacios y comentarios en líneas, cada una con su salto. Un comentario
// de bloque no se parte.
func splitLines(s string) []string {
	var out []string
	start := 0
	for i := 0; i < len(s); i++ {
		switch {
		case strings.HasPrefix(s[i:], "/*"):
			i += 2 + strings.Index(s[i+2:], "*/") + 1
		case strings.HasPrefix(s[i:], "//"):
			if n := strings.IndexByte(s[i:], '\n'); n >= 0 {
				i += n - 1
			} else {
				i = len(s)
			}
		case s[i] == '\n':
			out, start = append(out, s[start:i+1]), i+1
		}
	}
	return append(out, s[start:])
}
