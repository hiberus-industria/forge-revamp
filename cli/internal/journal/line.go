// Package journal es el diario de señales (12-telemetry.md § El diario): lo que
// las herramientas de IA envían, ya filtrado, en ficheros de ~/forge/telemetry
// durante 30 días. Lo escriben el receptor y el daemon, cada uno en su fichero,
// y lo lee el traductor.
//
// Un fichero por día UTC de escritura y proceso, AAAA-MM-DD.<proceso>.jsonl, con
// una línea JSON por registro.
package journal

import (
	"encoding/json"
	"time"
)

// Kind es la clase de un registro del diario.
type Kind string

// Clases de registro.
const (
	// Call cuenta uso: una llamada al modelo.
	Call Kind = "call"
	// Work es la señal de trabajo de la herramienta, o la que da la carpeta.
	Work Kind = "work"
	// Event son los demás registros de una herramienta que se guardan.
	Event Kind = "event"
	// Folder es el aviso de carpeta de un hook; lo escribe el receptor.
	Folder Kind = "folder"
	// Session es lo que una herramienta contesta de una sesión suya; lo
	// escribe el daemon.
	Session Kind = "session"
	// Usage es un uso ya traducido, con su contexto; lo escribe el daemon.
	Usage Kind = "usage"
)

// Origin es por dónde entró una señal.
type Origin string

// Orígenes.
const (
	// Port: la herramienta la envió al receptor.
	Port Origin = "port"
	// File: la herramienta la escribió en un fichero y la leyó el daemon.
	File Origin = "file"
)

// Line es un registro del diario.
type Line struct {
	Kind Kind `json:"kind"`
	// Source es la herramienta, según la tabla que reconoció el registro.
	Source string `json:"source"`
	// Origin no lo llevan Session ni Usage, que escribe el daemon.
	Origin Origin `json:"origin,omitempty"`
	// Name es el nombre con que la lista blanca reconoce el registro, o el del
	// hook: nunca lo que le siga en la señal, que puede ser texto de la persona.
	Name string `json:"name,omitempty"`
	// At es cuándo se escribió: lo pone Writer.
	At time.Time `json:"at"`
	// Start y End son las horas que trae la señal. Un log solo tiene Start.
	Start time.Time `json:"start,omitzero"`
	End   time.Time `json:"end,omitzero"`
	// Trace, Span y Parent son los ids del span.
	Trace  string `json:"trace,omitempty"`
	Span   string `json:"span,omitempty"`
	Parent string `json:"parent,omitempty"`
	// Res y Attrs son el recurso y los atributos de la lista blanca, con el
	// nombre y el valor con que llegaron: string, bool o json.Number.
	Res   map[string]any `json:"res,omitempty"`
	Attrs map[string]any `json:"attrs,omitempty"`
	// Unknown son los atributos que la tabla no conoce: su nombre y, si es un
	// número, su valor.
	Unknown map[string]*json.Number `json:"unknown,omitempty"`
	// Use es el uso de un registro Usage.
	Use *Use `json:"use,omitempty"`
}

// Use es lo que se apunta de un uso ya traducido: con qué contexto salió, para que
// volver a traducirlo no lo cambie (D114). Sin carpeta, repo o rama, van a null.
type Use struct {
	// Event es su eventId.
	Event    string  `json:"event"`
	Rev      int     `json:"rev"`
	Path     *string `json:"path"`
	PathKind *string `json:"pathKind"`
	Repo     *string `json:"repo"`
	Branch   *string `json:"branch"`
	// Measures son sus medidas, si la herramienta necesita recordarlas. Quien las
	// escribe sabe leerlas.
	Measures json.RawMessage `json:"measures,omitempty"`
}
