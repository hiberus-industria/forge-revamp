// Package collect es la base común de los recolectores de harness (04 § ACL
// de harnesses): la interfaz que implementa cada uno, los cursores, las
// comprobaciones de sentido y el ejecutor con la política de D104. Un
// recolector solo traduce su fuente; pausar, reintentar, guardar el cursor y
// encolar lo hace el ejecutor.
package collect

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect/schema"
	"github.com/hiberus-industria/forge/cli/internal/event"
	"github.com/hiberus-industria/forge/cli/internal/gitctx"
)

// ErrFormat indica un formato no reconocido: falta la estructura esperada de
// la fuente (tabla, columna, tipo de línea, ruta JSON clave). El ejecutor
// pausa el recolector sin guardar el cursor ni encolar nada de la pasada
// (D104). El mensaje que lo envuelve solo nombra estructura, nunca valores.
var ErrFormat = errors.New("source format not recognized")

// FormatError envuelve ErrFormat con lo que falta.
func FormatError(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrFormat, fmt.Sprintf(format, args...))
}

// Env es lo que un recolector sabe del equipo.
type Env struct {
	// UserHome es el home de la persona (de él cuelgan las fuentes).
	UserHome string
	// ForgeExe es la ruta absoluta del binario forge (la configuración de un
	// harness puede arrancar el daemon con ella, p. ej. VS Code en WSL).
	ForgeExe string
	// ForgeHome es la raíz de ~/forge (p. ej. telemetry/ para VS Code).
	ForgeHome string
	// GOOS es el sistema operativo ("linux", "darwin", "windows").
	GOOS string
	// Getenv lee una variable de entorno (p. ej. CLAUDE_CONFIG_DIR).
	Getenv func(string) string
	// Git resuelve repo, rama y ruta normalizada de un directorio de trabajo
	// (gitctx, cacheado por ruta). nil = sin contexto git (solo la ruta).
	Git GitResolver
}

// GitResolver resuelve el contexto de trabajo de una ruta (gitctx.Resolver).
type GitResolver interface {
	Resolve(ctx context.Context, path string) (gitctx.Context, error)
}

// Env devuelve la variable name, o "" si Env no tiene Getenv.
func (e Env) Env(name string) string {
	if e.Getenv == nil {
		return ""
	}
	return e.Getenv(name)
}

// Detection es lo que Detect averigua de un harness.
type Detection struct {
	Installed bool
	// Version del harness ("" si no se sabe).
	Version string
	// Paths son las fuentes que leerá. Solo para diagnóstico local.
	Paths []string
}

// VersionRange es el rango de versiones del harness con fixtures (D104).
type VersionRange struct {
	Min, Max string
}

// Batch es lo que saca una pasada de Collect.
type Batch struct {
	// Events son los consumos traducidos; deviceId lo pone la cola al enviar.
	Events []event.UsageEvent
	// Malformed cuenta los registros descartados por motivo (códigos fijos
	// del recolector, sin valores: "missing_message_id", "negative_tokens"…).
	Malformed map[string]int
	// Read son los registros candidatos a consumo leídos (los que podrían dar
	// un evento): es la base del umbral de malformados. Las líneas que el
	// recolector ignora por tipo no cuentan.
	Read int
}

// AddMalformed cuenta un registro descartado.
func (b *Batch) AddMalformed(reason string) {
	if b.Malformed == nil {
		b.Malformed = map[string]int{}
	}
	b.Malformed[reason]++
}

// MalformedTotal suma los descartados de todos los motivos.
func (b *Batch) MalformedTotal() int {
	n := 0
	for _, c := range b.Malformed {
		n += c
	}
	return n
}

// Collector traduce una fuente local a UsageEvent v1.
type Collector interface {
	// Kind es el tool.kind de sus eventos ("claude_code", "opencode"…).
	Kind() string
	// Detect dice si el harness está instalado, su versión y sus rutas.
	Detect(env Env) Detection
	// Tested es el rango de versiones con fixtures (D104).
	Tested() VersionRange
	// Activity dice si la fuente muestra uso desde since. Barato y sin leer
	// contenido (p. ej. la fecha de modificación de un fichero; D104).
	Activity(env Env, since time.Time) bool
	// Collect lee desde cur los registros posteriores a since y devuelve la
	// pasada y el cursor siguiente. ErrFormat = formato no reconocido; otro
	// error = fallo pasajero (fichero bloqueado…), se reintenta sin pausar.
	Collect(ctx context.Context, env Env, cur Cursor, since time.Time) (Batch, Cursor, error)
}

// SchemaDumper vuelca la estructura de la fuente sin ningún valor (forge
// debug schema, D104).
type SchemaDumper interface {
	Schema(ctx context.Context, env Env) ([]schema.Source, error)
}

// FixtureExtractor extrae muestras anonimizadas para tests (forge debug
// fixtures): escribe en dir y devuelve los ficheros creados.
type FixtureExtractor interface {
	Fixtures(ctx context.Context, env Env, dir string) ([]string, error)
}

// SourceCleaner lo implementa un recolector que limpia su fuente tras
// consumirla (VS Code: truncar el fichero OTEL, D65). El ejecutor solo lo
// llama tras guardar una pasada aceptada y sin registros malformados (en
// pausa no hay pasada aceptada, D104). Devuelve el cursor que corresponde a
// la fuente limpiada y si cambió; el ejecutor lo guarda. Un error no deshace
// la pasada: se registra y se reintenta en la siguiente.
type SourceCleaner interface {
	AfterCommit(ctx context.Context, env Env, cur Cursor) (next Cursor, changed bool, err error)
}

// Niveles de una comprobación de forge doctor.
const (
	CheckOK   = "ok"
	CheckWarn = "warn"
	CheckFail = "fail"
)

// Finding es una comprobación de forge doctor (08 § Comandos).
type Finding struct {
	// ID identifica la comprobación ("vscode.settings"); estable: viaja en el
	// heartbeat y el servidor lo usa en /admin/health.
	ID string
	// Status es CheckOK, CheckWarn o CheckFail.
	Status string
	// Code es el motivo en un código fijo, sin valores ("settings_missing").
	// Es lo único que viaja al servidor además de ID y Status.
	Code string
	// Title y Detail son el texto para la persona (es-ES). Detail puede
	// llevar rutas locales: no sale del equipo.
	Title, Detail string
	// Fix es el remedio sugerido.
	Fix string
	// Fixable: forge doctor --fix lo arregla (reaplica la configuración).
	Fixable bool
}

// Diagnoser lo implementa un recolector con comprobaciones propias de su
// harness para forge doctor (configuración, avisos). Solo lee metadatos y
// las claves de configuración que necesita (D4).
type Diagnoser interface {
	Diagnose(ctx context.Context, env Env) []Finding
}

// Configurer lo implementa un recolector cuyo harness necesita
// configuración para que Forge lo lea (08 § Configuración de harnesses).
type Configurer interface {
	// Targets describe lo que Configure tocaría en este equipo (vacío = el
	// harness no está o no hace falta nada), para pedir confirmación.
	Targets(env Env) []string
	// Configure deja la configuración de Forge: cambios mínimos e
	// idempotentes, con copia de seguridad. Devuelve los ficheros cambiados.
	Configure(env Env) (changed []string, err error)
}

// Registry son los recolectores que conoce este CLI.
type Registry []Collector

// Find devuelve el recolector de un tool.kind.
func (r Registry) Find(kind string) (Collector, bool) {
	i := slices.IndexFunc(r, func(c Collector) bool { return c.Kind() == kind })
	if i < 0 {
		return nil, false
	}
	return r[i], true
}

// Kinds devuelve los tool.kind registrados.
func (r Registry) Kinds() []string {
	out := make([]string, len(r))
	for i, c := range r {
		out[i] = c.Kind()
	}
	return out
}
