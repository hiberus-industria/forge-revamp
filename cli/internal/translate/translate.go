// Package translate convierte el diario de señales en usos (04-acl.md § ACL de
// harnesses, 12-telemetry.md): un traductor por herramienta, en su fichero, y un
// ejecutor (Runner) común a todos. La tabla de equivalencias de un traductor (Observe,
// Call y Locate) es pura: de la base de datos, de git, de la espera de la carpeta y de no
// contar dos veces se ocupa el ejecutor. Lo que ninguna señal trae se pide en Import y se
// cuadra en Finish, dentro de la transacción del ejecutor; solo lo necesita opencode.
package translate

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
	"github.com/hiberus-industria/forge/cli/internal/journal"
)

// Tools son las herramientas que Forge traduce, una por línea. run ejecuta opencode, a cuyo
// servicio se le pregunta lo que no dicen sus señales.
func Tools(run opencode.Run) []Tool {
	return []Tool{
		claudeCode,
		codex,
		copilot,
		openCode(opencode.Service{Run: run}, time.Now),
	}
}

// Tool es una herramienta con su traductor.
type Tool struct {
	// Source es su nombre en el diario.
	Source string
	// Kinds son los tool.kind de sus usos.
	Kinds []string
	// Rev es la revisión de su tabla de equivalencias (parserRev, D56). Se sube al
	// cambiar lo que sale de una misma señal; nunca lo que D114 da por inmutable.
	Rev int
	// KeepMeasures: el diario apunta también las medidas de cada uso.
	KeepMeasures bool
	// New crea su traductor, sin nada recordado.
	New func() Translator
}

// Translator traduce las señales de una herramienta, que recibe en el orden del
// diario. Lo que tenga que recordar de una a otra va en sus campos exportados: el
// ejecutor los guarda en JSON (cursors.state) con la posición, así que no pueden
// crecer sin límite.
type Translator interface {
	// Kind es el tool.kind de una señal.
	Kind(l journal.Line) string
	// Observe mira cada registro, cuente uso o no.
	Observe(l journal.Line) Observation
	// Call traduce un registro que cuenta uso. Sin evento y sin motivo, no es un uso ni
	// está mal formado. Solo depende del registro: el de una llamada que espera se
	// traduce otra vez al salir.
	Call(l journal.Line) (c *Call, malformed string)
	// Locate dice qué hacer con una llamada, con las carpetas conocidas de su sesión
	// en orden de hora.
	Locate(c Call, folders []Folder, now time.Time) Answer
}

// Observation es lo que enseña un registro.
type Observation struct {
	Folders []Folder
	// Missing son las señales que la herramienta numeró y no han llegado.
	Missing int
}

// Folder es dónde trabajaba una sesión, o un subagente suyo, desde un momento.
type Folder struct {
	Session, Agent string
	At             time.Time
	// Until es hasta cuándo, si la señal lo dice.
	Until time.Time
	// Path es la carpeta. Vacía, la señal solo da el repo y la rama, o ninguna de las
	// tres: entonces hubo algo ahí, y dónde lo dice otra.
	Path string
	// Repo es host/owner/name. El host puede ser un alias SSH: lo resuelve el ejecutor.
	Repo, Branch string
}

// Call es una llamada al modelo: un uso al que le falta su contexto.
type Call struct {
	Event event.UsageEvent
	// Agent es el subagente que la hizo, si la herramienta lo dice.
	Agent string
	// Line es su registro en el diario.
	Line journal.Line
	// SeenAt es cuándo la leyó Forge.
	SeenAt time.Time
}

// maxWait es lo que una llamada espera a su carpeta (12-telemetry.md § Carpeta, repo
// y rama).
const maxWait = 24 * time.Hour

// Expired dice si ya ha esperado bastante: sale con lo que haya.
func (c Call) Expired(now time.Time) bool { return now.Sub(c.SeenAt) >= maxWait }

// Answer es lo que se hace con una llamada.
type Answer struct {
	Do Action
	// Folder es la suya, con Send. Vacía, sale sin contexto.
	Folder Folder
	// Again es cuándo volver a mirarla, con Wait, aunque no llegue nada de su sesión:
	// como pronto, en la pasada siguiente. Vacío, cuando haya esperado bastante.
	Again time.Time
}

// Action es qué hacer con una llamada.
type Action int

// Acciones.
const (
	// Wait: aún no se sabe dónde se hizo.
	Wait Action = iota
	// Send: sale.
	Send
	// Drop: es copia de otra que ya cuenta.
	Drop
)

// Importer lo cumple el traductor cuya herramienta deja algo fuera del receptor: un
// fichero, o lo que contesta si se le pregunta. Import lo pasa al diario antes de cada
// pasada, y la pasada lo lee de ahí como lo demás. Un fallo no la para.
type Importer interface {
	Import(ctx context.Context, e Env) error
}

// Env es lo que Import puede usar.
type Env struct {
	DB *sql.DB
	// Journal es el diario del daemon, y Dir, su carpeta.
	Journal *journal.Writer
	Dir     string
}

// Finisher lo cumple el traductor que tiene que hacer algo con sus usos ya
// traducidos. Finish corre dentro de la transacción que los guarda. Puede completar en
// su sitio los de b.Uses con lo que su señal no trae (esfuerzo, sesión padre, iniciador,
// medidas o revisión) y devolver otros, con su contexto, que ninguna señal trae. Después
// pasan todos las comprobaciones de sentido. Lo que D114 no deja corregir, como la sesión
// padre, tiene que salir igual cada vez que se traduce.
type Finisher interface {
	Finish(ctx context.Context, b Batch) ([]event.UsageEvent, error)
}

// Batch es lo que sale de un lote.
type Batch struct {
	Tx *sql.Tx
	// Uses van con su contexto, también los que su canal descarta.
	Uses []event.UsageEvent
	// Noted es lo último que el diario apuntó de un uso: su revisión y, con KeepMeasures,
	// sus medidas (measures, en JSON). En una relectura están los usos apuntados desde su
	// día; en lo nuevo, solo los que un corte dejó sin guardar y los de esta pasada.
	Noted func(eventID string) (rev int, measures json.RawMessage, ok bool)
	// Context resuelve el de un uso que se añade, a partir de su carpeta y su hora. Si ese
	// uso ya salió una vez, vale el de entonces.
	Context func(f Folder, at time.Time) event.Context
	// Reread: se está volviendo a traducir algo ya contado.
	Reread bool
}

// Report es lo que ha visto una pasada de un tool.kind.
type Report struct {
	Kind string
	// LastSignal es la hora de la última señal de la herramienta, sea cual sea.
	LastSignal time.Time
	// LastWork es la de la última que dice que llamó al modelo.
	LastWork time.Time
	// LastCall es la de la última llamada con tokens: también las que esperan su
	// carpeta y las que descarta su canal.
	LastCall time.Time
	// Calls son las llamadas leídas, Queued los usos que han entrado en la cola y
	// Waiting las llamadas que esperan.
	Calls, Queued, Waiting int
	// Discarded son los usos que Forge no registra (D58), por proveedor.
	Discarded map[string]int64
	// Malformed son las llamadas que no se entienden, por motivo.
	Malformed map[string]int
	// Unknown son los atributos de una llamada que la lista blanca no conoce.
	Unknown map[string]int
	// Missing son las señales que la herramienta numeró y no han llegado.
	Missing int
}
