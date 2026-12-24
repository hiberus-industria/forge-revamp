// Package signals es la lista blanca de la telemetría de las herramientas
// (12-telemetry.md § Seguridad y privacidad, D4): qué registros se guardan en el
// diario y con qué atributos. Un fichero por herramienta con su tabla, y un filtro
// puro (Filter), que usan el receptor y, para lo que llega por fichero, el daemon.
//
// No importa la base de datos ni git: el receptor no puede depender de ellos.
package signals

import (
	"time"

	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// Tools son las tablas de todas las herramientas.
func Tools() []Tool { return []Tool{claudeCode, codex, copilot, opencode} }

// Tool es la tabla de una herramienta.
type Tool struct {
	// Source es su nombre en el diario.
	Source string
	// Records son los registros que se guardan. Vale el primero que casa.
	Records []Record
	// Ignored son los atributos que Forge conoce y no usa: no se guardan ni se
	// apuntan como desconocidos.
	Ignored []string
	// Hooks son los suyos que avisan de la carpeta. Los que reciben texto no pueden
	// estar (12-telemetry.md § Carpeta, repo y rama).
	Hooks []string
}

// Signal es el tipo de una señal de OpenTelemetry.
type Signal int

// Señales que Forge mira.
const (
	Log Signal = iota
	Span
)

// Record es un registro que se guarda y sus atributos.
type Record struct {
	// Name es el que va al diario.
	Name string
	// NamedBy es el atributo que da el nombre si Name está vacío.
	NamedBy string
	Kind    journal.Kind
	Signal  Signal
	Match   func(Raw) bool
	Attrs   []Attr
}

// Raw es una señal ya decodificada, venga del puerto o de un fichero. Un valor es
// string, bool, json.Number o, si es una lista, []any; lo demás es de otro tipo.
type Raw struct {
	Signal Signal
	// Name es el nombre del span. Un log no tiene nombre ni ids.
	Name                string
	Trace, Span, Parent string
	Start, End          time.Time
	Res, Attrs          map[string]any
}

// resource son los atributos del recurso que se guardan, iguales en todas.
var resource = texts("service.name", "service.version", "service.namespace")
