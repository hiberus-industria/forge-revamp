// Package event contiene el contrato UsageEvent v1 (tipos generados desde
// contracts/usage-event.v1.schema.json), su validación y el cálculo de eventId.
package event

//go:generate go run ./gen

// SchemaVersion es el valor fijo del campo "schema" del contrato.
const SchemaVersion = "forge.usage.v1"

// Valores de los enums nulables del contrato. go-jsonschema los envuelve en
// un struct con Value; estos constructores evitan escribir cadenas sueltas.

// NewInitiator devuelve el origen de la llamada (D89): "user", "agent",
// "subagent" o "compaction".
func NewInitiator(v string) *UsageEventInitiator { return &UsageEventInitiator{Value: v} }

// NewEffort devuelve el nivel de razonamiento normalizado (D89): "low",
// "medium", "high" o "max".
func NewEffort(v string) *UsageEventEffort { return &UsageEventEffort{Value: v} }

// NewPathKind devuelve la convención de la ruta: "posix", "windows" o "wsl".
// Un contexto sin ruta deja PathKind a nil (se serializa como null).
func NewPathKind(v string) *UsageEventContextPathKind {
	return &UsageEventContextPathKind{Value: v}
}
