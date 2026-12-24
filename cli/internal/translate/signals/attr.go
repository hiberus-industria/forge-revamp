package signals

import (
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Attr es un atributo de la lista blanca.
type Attr struct {
	Name string
	// clean devuelve lo que se guarda (nil = nada). Con false el valor no es del
	// tipo que se esperaba, y el atributo se trata como uno desconocido.
	clean func(any) (any, bool)
}

// Tamaños máximos de un texto y de una ruta, en bytes.
const (
	maxText = 256
	maxPath = 4096
)

func attrs(groups ...[]Attr) []Attr {
	var out []Attr
	for _, g := range groups {
		out = append(out, g...)
	}
	return out
}

func each(clean func(any) (any, bool), names []string) []Attr {
	out := make([]Attr, len(names))
	for i, n := range names {
		out[i] = Attr{Name: n, clean: clean}
	}
	return out
}

// texts son identificadores y nombres cortos: sesión, modelo, versión…
func texts(names ...string) []Attr {
	return each(func(v any) (any, bool) { return cleanText(v, maxText) }, names)
}

// paths son carpetas.
func paths(names ...string) []Attr {
	return each(func(v any) (any, bool) { return cleanText(v, maxPath) }, names)
}

// cleanText quita los caracteres de control: un NUL no cabe en la base de datos
// del servidor.
func cleanText(v any, limit int) (any, bool) {
	s, ok := v.(string)
	if !ok || len(s) > limit || !utf8.ValidString(s) {
		return nil, false
	}
	return strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, s), true
}

// nums son números. Se guardan como llegan, también si es como texto: hay claves
// que se forman con ellos.
func nums(names ...string) []Attr {
	return each(func(v any) (any, bool) {
		if s, ok := v.(string); ok {
			return s, isNumber(s)
		}
		n, ok := v.(json.Number)
		return v, ok && isNumber(string(n))
	}, names)
}

// number es un número de JSON de un tamaño razonable.
var number = regexp.MustCompile(`^-?(0|[1-9][0-9]{0,24})(\.[0-9]{1,24})?([eE][+-]?[0-9]{1,3})?$`)

func isNumber(s string) bool { return number.MatchString(s) }

// flags son verdaderos o falsos.
func flags(names ...string) []Attr {
	return each(func(v any) (any, bool) {
		_, ok := v.(bool)
		return v, ok
	}, names)
}

// present son atributos de los que solo se guarda que estaban: su valor puede ser
// un equipo interno o un texto.
func present(names ...string) []Attr {
	return each(func(any) (any, bool) { return true, true }, names)
}

// oneOf es un atributo, o una lista, que puede traer texto de la persona: solo se
// guarda si es uno de estos valores.
func oneOf(name string, values ...string) []Attr {
	return known(name, values, func(s, value string) bool { return s == value })
}

// startsWith es como oneOf, y vale también si empieza por uno de ellos: se guarda ese,
// nunca lo que le siga.
func startsWith(name string, values ...string) []Attr {
	return known(name, values, strings.HasPrefix)
}

func known(name string, values []string, is func(s, value string) bool) []Attr {
	return []Attr{{Name: name, clean: func(v any) (any, bool) {
		list, ok := v.([]any)
		if !ok {
			list = []any{v}
		}
		for _, item := range list {
			s, _ := item.(string)
			for _, value := range values {
				if is(s, value) {
					return value, true
				}
			}
		}
		return nil, true
	}}}
}

// repo es un repositorio: owner/name tal cual, o una URL, que puede llevar
// credenciales, sin ellas (host/owner/name, con el host como llega).
func repo(name string) []Attr {
	return []Attr{{Name: name, clean: func(v any) (any, bool) {
		s, ok := v.(string)
		if !ok {
			return nil, false
		}
		s = repoPath(strings.TrimSpace(s))
		if s == "" {
			return nil, true
		}
		return cleanText(s, maxText)
	}}}
}

var (
	ownerName = regexp.MustCompile(`^[\w.-]+(/[\w.-]+)+$`)
	// scpLike es usuario@host:owner/name, la forma corta de SSH.
	scpLike = regexp.MustCompile(`^(?:[^@/\s]+@)?([\w.-]+):(\S+)$`)
	// windowsPath es una carpeta, que se parece a scpLike.
	windowsPath = regexp.MustCompile(`^.:[\\/]`)
	// remotePath es la ruta de una URL. Admite espacios, tildes y ~, que hay servidores
	// que los usan, y no lo que separa unas credenciales.
	remotePath = regexp.MustCompile(`^[^/\\@:?#]+(/[^/\\@:?#]+)+$`)
	// dots es un segmento . o ..: el de una carpeta, no el de un repositorio.
	dots = regexp.MustCompile(`(^|/)\.\.?(/|$)`)
)

// repoPath admite las mismas URL que gitctx.CanonicalRepo, que el receptor no puede
// usar: una de file:// llevaría una carpeta de la persona.
func repoPath(s string) string {
	var host, path string
	if strings.Contains(s, "://") {
		u, err := url.Parse(s)
		if err != nil {
			return ""
		}
		switch u.Scheme {
		case "ssh", "git+ssh", "ssh+git", "https", "http", "git":
		default:
			return ""
		}
		host, path = u.Hostname(), u.Path
	} else if m := scpLike.FindStringSubmatch(s); m != nil && !windowsPath.MatchString(s) {
		host, path = m[1], m[2]
	} else if s = strings.TrimSuffix(s, ".git"); ownerName.MatchString(s) && !dots.MatchString(s) {
		return s
	}
	path = strings.TrimSuffix(strings.Trim(path, "/"), ".git")
	path = strings.TrimSuffix(path, "/")
	if host == "" || !remotePath.MatchString(path) || dots.MatchString(path) {
		return ""
	}
	return host + "/" + path
}

// effortLevel es un nivel de esfuerzo: una palabra corta.
var effortLevel = regexp.MustCompile(`^[a-z_-]{1,16}$`)

// effort es un JSON con las opciones de una petición, que puede llevar código:
// solo se guarda el nivel de esfuerzo, esté donde lo ponga cada modelo.
func effort(name string) []Attr {
	return []Attr{{Name: name, clean: func(v any) (any, bool) {
		s, ok := v.(string)
		if !ok {
			return nil, false
		}
		var o struct {
			Reasoning struct {
				Effort any `json:"effort"`
			} `json:"reasoning"`
			OutputConfig struct {
				Effort any `json:"effort"`
			} `json:"output_config"`
			ReasoningEffort any `json:"reasoning_effort"`
		}
		// Un campo de otra forma no quita los demás: Unmarshal sigue leyendo.
		_ = json.Unmarshal([]byte(s), &o)
		for _, e := range []any{o.Reasoning.Effort, o.OutputConfig.Effort, o.ReasoningEffort} {
			if level, ok := e.(string); ok && effortLevel.MatchString(level) {
				return level, true
			}
		}
		return nil, true
	}}}
}
