// Package tomlkeys cambia claves de una tabla de un fichero TOML de la persona, línea a
// línea: comentarios, orden y formato de lo demás se quedan como están. El resultado se
// relee: si no dice justo lo que tenía más lo pedido, no vale (ErrLayout).
//
// Sin marcas de bloque: Codex escribe sus tablas delante del comentario final del
// fichero, y quedarían dentro.
package tomlkeys

import (
	"bytes"
	"errors"
	"reflect"
	"regexp"
	"slices"
	"strings"

	"github.com/BurntSushi/toml"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// ErrLayout es que la tabla está escrita de una forma que la edición por líneas no
// entiende (en una línea, con claves punteadas…).
var ErrLayout = errors.New("unsupported file layout")

// KV es una clave de la tabla, con su valor en TOML.
type KV struct{ Key, Value string }

// Tree es el fichero leído, o un *textfile.SyntaxError.
func Tree(data []byte) (map[string]any, error) {
	tree := map[string]any{}
	if err := toml.Unmarshal(data, &tree); err != nil {
		syntax := &textfile.SyntaxError{Format: "TOML"}
		if e, ok := errors.AsType[toml.ParseError](err); ok {
			syntax.Line = e.Position.Line
		}
		return nil, syntax
	}
	return tree, nil
}

// Set deja kvs en table, que crea al final si falta.
func Set(data []byte, table string, kvs []KV) ([]byte, error) {
	want, err := Tree(data)
	if err != nil {
		return nil, err
	}
	in, ok := want[table].(map[string]any)
	if !ok {
		if want[table] != nil {
			return nil, ErrLayout
		}
		in = map[string]any{}
		want[table] = in
	}
	f := split(data)
	if f.header(table) < 0 {
		if ok {
			return nil, ErrLayout // definida de otra forma: con su cabecera además, Codex no arrancaría
		}
		f.append("", "["+table+"]")
	}
	for _, kv := range kvs {
		v, err := Tree([]byte("v = " + kv.Value))
		if err != nil {
			return nil, err
		}
		in[kv.Key] = v["v"]
		f.set(table, kv.Key, kv.Key+" = "+kv.Value)
	}
	return f.checked(want)
}

// Restore deja en las claves keys de table lo que tenían en original, con su línea, o las
// quita si no estaban. Con ellas se va la tabla si queda vacía y original no la tiene.
func Restore(data, original []byte, table string, keys []string) ([]byte, error) {
	want, err := Tree(data)
	if err != nil {
		return nil, err
	}
	old, err := Tree(original)
	if err != nil {
		return nil, err
	}
	in, ok := want[table].(map[string]any)
	if !ok {
		return data, nil
	}
	oldIn, _ := old[table].(map[string]any)
	f, was := split(data), split(original)
	for _, key := range keys {
		if v, ok := oldIn[key]; ok {
			in[key] = v
			f.set(table, key, was.line(table, key))
			continue
		}
		delete(in, key)
		if i := f.key(table, key); i >= 0 {
			f.lines = slices.Delete(f.lines, i, i+1)
		}
	}
	if len(in) == 0 && old[table] == nil && f.drop(table) {
		delete(want, table)
	}
	return f.checked(want)
}

// Same dice si dos ficheros son iguales salvo espacios al final de las líneas y líneas
// vacías al final.
func Same(a, b []byte) bool {
	trim := func(data []byte) []string {
		lines := strings.Split(strings.TrimRight(string(data), " \t\r\n"), "\n")
		for i := range lines {
			lines[i] = strings.TrimRight(lines[i], " \t\r")
		}
		return lines
	}
	return slices.Equal(trim(a), trim(b))
}

// Format compara ficheros TOML.
var Format = textfile.Format{Same: Same, Empty: func(data []byte) bool { return Same(data, nil) }}

// file son las líneas de un fichero, sin su salto.
type file struct {
	lines []string
	eol   string
}

func split(data []byte) *file {
	f := &file{eol: "\n"}
	if bytes.Contains(data, []byte("\r\n")) {
		f.eol = "\r\n"
	}
	if len(data) > 0 {
		f.lines = strings.SplitAfter(string(data), "\n")
	}
	return f
}

func (f *file) checked(want map[string]any) ([]byte, error) {
	out := []byte(strings.Join(f.lines, ""))
	if got, err := Tree(out); err != nil || !reflect.DeepEqual(got, want) {
		return nil, ErrLayout
	}
	return out, nil
}

func (f *file) append(texts ...string) {
	n := len(f.lines)
	if n > 0 && f.lines[n-1] == "" {
		n--
	}
	f.lines = f.lines[:n]
	if n == 0 {
		texts = texts[1:] // sin línea de separación
	} else if !strings.HasSuffix(f.lines[n-1], "\n") {
		f.lines[n-1] += f.eol
	}
	for _, t := range texts {
		f.lines = append(f.lines, t+f.eol)
	}
}

var anyTable = regexp.MustCompile(`^\s*\[`)

// name es una clave, con comillas o sin ellas.
func name(key string) string {
	k := regexp.QuoteMeta(key)
	return `(?:` + k + `|"` + k + `"|'` + k + `')`
}

// header es la línea que abre table, o -1.
func (f *file) header(table string) int {
	re := regexp.MustCompile(`^\s*\[\s*` + name(table) + `\s*\]\s*(?:#.*)?$`)
	return slices.IndexFunc(f.lines, func(l string) bool { return re.MatchString(strings.TrimRight(l, "\r\n")) })
}

// body son las líneas de table: de la siguiente a su cabecera a la que abre otra.
func (f *file) body(table string) (from, to int) {
	h := f.header(table)
	if h < 0 {
		return 0, 0
	}
	from = h + 1
	if n := slices.IndexFunc(f.lines[from:], anyTable.MatchString); n >= 0 {
		return from, from + n
	}
	return from, len(f.lines)
}

// key es la línea de una clave de table, o -1.
func (f *file) key(table, key string) int {
	re := regexp.MustCompile(`^\s*` + name(key) + `\s*=`)
	from, to := f.body(table)
	if i := slices.IndexFunc(f.lines[from:to], re.MatchString); i >= 0 {
		return from + i
	}
	return -1
}

func (f *file) line(table, key string) string {
	if i := f.key(table, key); i >= 0 {
		return strings.TrimRight(f.lines[i], "\r\n")
	}
	return ""
}

// set cambia la línea de una clave, o la añade tras la última de su tabla.
func (f *file) set(table, key, text string) {
	if i := f.key(table, key); i >= 0 {
		f.lines[i] = text + f.eol
		return
	}
	from, to := f.body(table)
	if from == 0 {
		return // no está como tabla: lo ve checked
	}
	for to > from && strings.TrimSpace(f.lines[to-1]) == "" {
		to--
	}
	if !strings.HasSuffix(f.lines[to-1], "\n") {
		f.lines[to-1] += f.eol
	}
	f.lines = slices.Insert(f.lines, to, text+f.eol)
}

// drop quita la cabecera de una tabla que se ha quedado sin nada, y la línea vacía que la
// separa de lo anterior.
func (f *file) drop(table string) bool {
	from, to := f.body(table)
	if from == 0 || strings.TrimSpace(strings.Join(f.lines[from:to], "")) != "" {
		return false // con un comentario de la persona dentro, se queda
	}
	h := from - 1
	if h > 0 && strings.TrimSpace(f.lines[h-1]) == "" {
		h--
	}
	f.lines = slices.Delete(f.lines, h, from)
	return true
}
