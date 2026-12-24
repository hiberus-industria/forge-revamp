package harnesscfg

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// Variables con las que la persona puede enviar la telemetría a otro sitio.
const (
	EndpointVar        = "OTEL_EXPORTER_OTLP_ENDPOINT"
	CopilotFileVar     = "COPILOT_OTEL_FILE_EXPORTER_PATH"
	CopilotTypeVar     = "COPILOT_OTEL_EXPORTER_TYPE"
	CopilotEndpointVar = "COPILOT_OTEL_ENDPOINT"
)

// Setting es el valor de una variable en uno de los sitios donde la persona la pone.
type Setting struct {
	Value string
	// Where es el sitio. Es lo único que se puede enseñar.
	Where string
}

// Settings busca la variable name donde la persona la haya puesto, sin ejecutar nada suyo:
// el entorno de este proceso, el del usuario en Windows, launchctl y los ficheros de
// arranque de su shell. El daemon no ve lo que exporta un shell, y por eso se leen. No
// salen los valores vacíos.
func (e Env) Settings(ctx context.Context, name string) ([]Setting, error) {
	var out []Setting
	add := func(value, where string) {
		if value != "" {
			out = append(out, Setting{value, name + " (" + where + ")"})
		}
	}
	add(e.Var(name), "entorno")
	if e.UserEnv != nil {
		v, _, err := e.UserEnv.Get(name)
		if err != nil {
			return nil, err
		}
		add(v, "variables de usuario")
	}
	if e.GOOS == "darwin" && e.Run != nil {
		if v, err := e.Run(ctx, "launchctl", "getenv", name); err == nil { // falla si no está puesta
			add(strings.TrimSpace(string(v)), "launchctl")
		}
	}
	if e.GOOS == "windows" {
		return out, nil
	}
	for _, p := range e.startupFiles() {
		data, err := os.ReadFile(p)
		if err != nil {
			continue // no está, o tampoco la puede leer su shell
		}
		for _, v := range assigned(data, name) {
			add(v, p)
		}
	}
	return out, nil
}

// Foreign es el primer sitio donde name tiene un valor que no es de Forge, o "".
func (e Env) Foreign(ctx context.Context, name string, own func(string) bool) (where string, err error) {
	all, err := e.Settings(ctx, name)
	for _, s := range all {
		if !own(s.Value) {
			return s.Where, err
		}
	}
	return "", err
}

// ForeignEndpoint es dónde la persona envía la telemetría de todos sus programas a otro
// sitio (OTEL_EXPORTER_OTLP_ENDPOINT), o "".
func (e Env) ForeignEndpoint(ctx context.Context) (where string, err error) {
	return e.Foreign(ctx, EndpointVar, func(v string) bool { return e.OwnURL(v, "") })
}

// startupFiles son los ficheros que lee el shell de la persona. Más que los que cambia
// Forge: una variable puede estar en cualquiera.
func (e Env) startupFiles() []string {
	var out []string
	for _, n := range []string{".profile", ".bash_profile", ".bash_login", ".bashrc", ".zshenv", ".zprofile", ".zshrc", ".zlogin"} {
		out = append(out, filepath.Join(e.UserHome, n))
	}
	fish := filepath.Join(e.ConfigDir(), "fish")
	more, _ := filepath.Glob(filepath.Join(fish, "conf.d", "*.fish"))
	return append(append(out, filepath.Join(fish, "config.fish")), more...)
}

// assigned son los valores que un fichero de shell da a name: NAME=valor o, en fish,
// set -gx NAME valor. No mira los comentarios, los bloques de Forge ni lo que solo vale
// para una orden (NAME=valor orden).
func assigned(data []byte, name string) []string {
	if clean := textfile.WithoutBlocks(data); clean != nil {
		data = clean
	}
	var out []string
	for line := range strings.Lines(strings.ReplaceAll(string(data), "\\\n", " ")) {
		for _, words := range statements(line) {
			out = append(out, values(words, name)...)
		}
	}
	return out
}

var (
	assignment = regexp.MustCompile(`^[A-Za-z_]\w*=`)
	// Palabras que pueden ir delante de una orden, y órdenes que ponen variables.
	keywords = []string{"then", "do", "else", "{", "and", "or", "begin"}
	exports  = []string{"export", "declare", "typeset"}
)

// values son los valores que una orden, ya partida en palabras, da a name.
func values(words []string, name string) []string {
	for len(words) > 0 && slices.Contains(keywords, words[0]) {
		words = words[1:]
	}
	if len(words) == 0 {
		return nil
	}
	if words[0] == "set" { // fish
		rest := words[1:]
		for len(rest) > 0 && strings.HasPrefix(rest[0], "-") {
			rest = rest[1:]
		}
		if len(rest) > 1 && len(rest) < len(words)-1 && rest[0] == name {
			return rest[1:2]
		}
		return nil
	}
	if !slices.Contains(exports, words[0]) && slices.ContainsFunc(words, func(w string) bool { return !assignment.MatchString(w) }) {
		return nil
	}
	var out []string
	for _, w := range words {
		if v, ok := strings.CutPrefix(w, name+"="); ok {
			out = append(out, v)
		}
	}
	return out
}

// statements parte una línea de shell en órdenes, y cada una en palabras ya sin comillas.
// Unas comillas sin cerrar llegan hasta el final de la línea.
func statements(line string) [][]string {
	var out [][]string
	var words []string
	var word strings.Builder
	var quote rune
	started, escaped := false, false
	endWord := func() {
		if started {
			words = append(words, word.String())
		}
		word.Reset()
		started = false
	}
	end := func() {
		endWord()
		if len(words) > 0 {
			out = append(out, words)
		}
		words = nil
	}
scan:
	for _, c := range line {
		switch {
		case escaped:
			word.WriteRune(c)
			escaped = false
		case c == '\\' && quote != '\'':
			started, escaped = true, true
		case quote != 0:
			if c == quote {
				quote = 0
			} else {
				word.WriteRune(c)
			}
		case strings.ContainsRune("\"'`", c):
			quote, started = c, true
		case unicode.IsSpace(c):
			endWord()
		case strings.ContainsRune(";&|()<>", c):
			end()
		case c == '#' && !started:
			break scan
		default:
			started = true
			word.WriteRune(c)
		}
	}
	end()
	return out
}
