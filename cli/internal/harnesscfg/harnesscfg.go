// Package harnesscfg pone la telemetría de cada herramienta en su configuración, dice en
// qué estado está y la deja como estaba al desinstalar (12-telemetry.md § Activación,
// 08-cli.md § Configuración de harnesses). Cada herramienta va en su paquete y la lista,
// en tools.
//
// Es la configuración de otra persona: lo que no se entiende no se toca, y un valor suyo
// tampoco, aunque se parezca al de Forge.
package harnesscfg

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// Env es lo que hace falta de un equipo para configurar sus herramientas. Todo lo que se
// lee o se escribe cuelga de aquí: nada mira el home del proceso.
type Env struct {
	// UserHome es el home de la persona, y ForgeHome, la raíz de ~/forge.
	UserHome, ForgeHome string
	// ForgeExe es la ruta absoluta del binario forge.
	ForgeExe string
	// GOOS es el sistema operativo ("linux", "darwin", "windows"), y WSL, si es una distro.
	GOOS string
	WSL  bool
	// Port es el puerto en el que este equipo recibe la telemetría.
	Port int
	// Getenv lee una variable del entorno (p. ej. CLAUDE_CONFIG_DIR).
	Getenv func(string) string
	// Run ejecuta un programa del sistema (launchctl) y da su salida. nil = no se ejecuta nada.
	Run func(ctx context.Context, name string, args ...string) ([]byte, error)
	// UserEnv son las variables del usuario de Windows. nil en los demás.
	UserEnv UserEnv
	// Root es la raíz del sistema, de la que cuelgan las políticas de la empresa. Vacía, la
	// de verdad; los tests ponen otra.
	Root string
}

// UserEnv son las variables de entorno de un usuario de Windows (HKCU\Environment).
type UserEnv interface {
	Get(name string) (value string, ok bool, err error)
	Set(name, value string) error
	Unset(name string) error
}

// ErrNoHome es que falta el home: sin saber de quién es la configuración no se toca nada.
var ErrNoHome = errors.New("user home and forge home are required")

// Valid dice si se puede trabajar con este entorno.
func (e Env) Valid() error {
	if !filepath.IsAbs(e.UserHome) || !filepath.IsAbs(e.ForgeHome) {
		return ErrNoHome
	}
	return nil
}

// Var devuelve la variable name, o "".
func (e Env) Var(name string) string {
	if e.Getenv == nil {
		return ""
	}
	return e.Getenv(name)
}

// Dir es la carpeta de una herramienta: la que diga la variable name o, si no, la que
// cuelga del home con esos nombres.
func (e Env) Dir(name string, def ...string) string {
	if v := e.Var(name); v != "" {
		return v
	}
	return filepath.Join(append([]string{e.UserHome}, def...)...)
}

// ConfigDir es la carpeta de configuración de la persona: $XDG_CONFIG_HOME o ~/.config.
func (e Env) ConfigDir() string { return e.Dir("XDG_CONFIG_HOME", ".config") }

// System es una ruta del sistema (una política de la empresa). Bajo otra raíz no lleva
// unidad.
func (e Env) System(p string) string {
	if e.Root != "" {
		p = strings.TrimPrefix(p, "C:")
	}
	return e.Root + p
}

// ForgeCommand es el binario que se escribe en una configuración: con su ruta, porque el
// PATH de una herramienta puede no tener su carpeta.
func (e Env) ForgeCommand() string {
	if e.ForgeExe != "" {
		return e.ForgeExe
	}
	return "forge"
}

// URL es el destino que Forge pone a una herramienta, con la ruta path ("" o "/v1/logs").
func (e Env) URL(path string) string { return "http://127.0.0.1:" + strconv.Itoa(e.Port) + path }

// Puertos que Forge puede haber puesto: el de todos los equipos y los de una distro de WSL
// (12-telemetry.md § Seguridad y privacidad).
const firstPort, lastPort = 47318, 47418

// OwnURL dice si un destino es de Forge, de esta versión o de otra: justo lo que escribe
// URL, con cualquiera de sus puertos.
func (e Env) OwnURL(value, path string) bool {
	u, err := url.Parse(value)
	if err != nil {
		return false
	}
	return e.ownPort(u.Port()) && value == "http://127.0.0.1:"+u.Port()+path
}

func (e Env) ownPort(s string) bool {
	port, err := strconv.Atoi(s)
	return err == nil && strconv.Itoa(port) == s && (port == e.Port || port >= firstPort && port <= lastPort)
}

// Ficheros que Forge ha puesto a una herramienta para que deje su telemetría, dentro de
// ~/forge/telemetry.
const (
	// CopilotCLIFile es el de Copilot CLI. Con la variable que se lo dice, también escribe
	// ahí la extensión de Copilot de VS Code.
	CopilotCLIFile = "copilot-cli.jsonl"
	// vscodeFile es el de versiones anteriores.
	vscodeFile = "vscode/copilot-chat.jsonl"
)

// OwnFile dice si una ruta es la de un fichero de telemetría de Forge, también de otra
// versión o de otro equipo: los ajustes de VS Code viajan de uno a otro.
func (e Env) OwnFile(value string) bool {
	value = strings.ReplaceAll(value, `\`, "/")
	for _, f := range []string{CopilotCLIFile, vscodeFile} {
		if value == filepath.ToSlash(e.ForgeHome)+"/telemetry/"+f || strings.HasSuffix(value, "/forge/telemetry/"+f) {
			return true
		}
	}
	return false
}

var (
	anyURL     = regexp.MustCompile(`http://127\.0\.0\.1:(\d+)`)
	statusline = regexp.MustCompile(`\bforge(?:\.exe)?["'\\]* statusline\b`)
)

// mentions dice si un fichero que no se entiende nombra algo de Forge: un destino, un
// fichero de telemetría o la statusline.
func (e Env) mentions(data []byte) bool {
	for _, m := range anyURL.FindAllSubmatch(data, -1) {
		if e.ownPort(string(m[1])) {
			return true
		}
	}
	paths := strings.NewReplacer(`\\`, "/", `\`, "/").Replace(string(data))
	return strings.Contains(paths, "/forge/telemetry/") || strings.Contains(paths, filepath.ToSlash(e.ForgeHome)+"/telemetry/") || statusline.Match(data)
}

// Unreadable es lo que hace Remove con un fichero que no se entiende (cause). Si no nombra
// nada de Forge, se queda como está; si lo nombra, lo tiene que quitar la persona, y undo le
// dice qué.
func (e Env) Unreadable(path string, data []byte, cause error, undo string) ([]byte, error) {
	if !e.mentions(data) {
		return data, nil
	}
	return nil, &ManualError{Path: path, Undo: undo, Err: cause}
}

// OwnCommand dice si un programa con sus argumentos es una orden de Forge.
func OwnCommand(exe string, args []string, command string) bool {
	base := exe[strings.LastIndexAny(exe, `/\`)+1:]
	return (base == "forge" || base == "forge.exe") && len(args) > 0 && args[0] == command
}

// Detection es lo que se averigua de una herramienta sin abrir sus ficheros.
type Detection struct {
	Installed bool
	// Version de la herramienta ("" si no se sabe).
	Version string
	// Paths son sus ficheros: los que lee un recolector o los que cambia Apply.
	Paths []string
}

// Config es el estado de la configuración de una herramienta.
type Config int

// Estados. Los nombres de sus motivos están en 12-telemetry.md § Cuando no llega algo.
const (
	// Missing: falta la configuración de Forge, o ha cambiado.
	Missing Config = iota
	// Applied: está puesta.
	Applied
	// OtherDestination: la persona envía su telemetría a otro sitio. No se toca.
	OtherDestination
	// Managed: la fija su empresa.
	Managed
)

// Inspection es cómo está la configuración de una herramienta.
type Inspection struct {
	State Config
	// Where dice dónde está el otro destino, la política o lo que falta: un fichero, una
	// clave o una variable. Nunca su valor.
	Where string
}

// Change es lo que ha hecho Apply o Remove.
type Change struct {
	// Files son los ficheros cambiados (o la variable de Windows).
	Files []string
	// Telemetry: ha cambiado la telemetría, y la herramienta tiene que volver a arrancar
	// para enterarse.
	Telemetry bool
	// Deferred: falta algo que se hará en otra pasada, porque la herramienta está
	// respondiendo y cambiarlo ahora cortaría la respuesta.
	Deferred bool
}

// Add junta dos cambios.
func (c *Change) Add(o Change) {
	c.Files = append(c.Files, o.Files...)
	c.Telemetry = c.Telemetry || o.Telemetry
	c.Deferred = c.Deferred || o.Deferred
}

// Tool es una herramienta que Forge configura. Las tres operaciones se pueden repetir.
type Tool interface {
	// Kind es su tool.kind.
	Kind() string
	// Detect dice si está en este equipo.
	Detect(e Env) Detection
	// Inspect dice cómo está su telemetría. No escribe nada.
	Inspect(ctx context.Context, e Env) (Inspection, error)
	// Apply deja la configuración de Forge. Con otro destino, o si la fija la empresa,
	// quita lo que Forge tuviera puesto de telemetría y no pone nada.
	Apply(ctx context.Context, e Env) (Change, error)
	// Remove deja todo como estaba antes de Forge.
	Remove(ctx context.Context, e Env) (Change, error)
}

// ManualError es un fichero que Forge no puede cambiar, porque no lo entiende o porque es
// de un programa que no está, y que no ha tocado. Lo arregla la persona.
type ManualError struct {
	// Path es la ruta que ella conoce, sin resolver sus enlaces simbólicos.
	Path string
	// Fix es lo que tiene que hacer en él para que Forge pueda configurarlo (es-ES). Vacío, se
	// le dice que lo corrija.
	Fix string
	// Write es lo que tiene que escribir en él para configurar la herramienta.
	Write string
	// Undo es lo que tiene que hacer para quitar lo de Forge (es-ES).
	Undo string
	Err  error
}

func (e *ManualError) Error() string {
	return fmt.Sprintf("%s: %v: not changed, edit it by hand", e.Path, e.Err)
}

func (e *ManualError) Unwrap() error { return e.Err }

// Help dice a la persona, sin punto final, qué hacer para que la herramienta quede
// configurada (es-ES).
func (e *ManualError) Help() string {
	fix := e.Fix
	if fix == "" {
		where := e.Path
		if s, ok := errors.AsType[*textfile.SyntaxError](e.Err); ok && s.Line > 0 {
			where += fmt.Sprintf(" (línea %d)", s.Line)
		}
		fix = "Corrige " + where + ", que Forge no entiende,"
	}
	return fix + " y ejecuta forge doctor --fix"
}

// ByHand separa de un error, que puede juntar varios, los ficheros que tiene que cambiar la
// persona del resto.
func ByHand(err error) (manual []*ManualError, rest []error) {
	if _, ok := errors.AsType[*ManualError](err); !ok {
		if err != nil {
			rest = []error{err}
		}
		return nil, rest
	}
	switch e := err.(type) { //nolint:errorlint // recorre el árbol entero, no busca el primero
	case *ManualError:
		return []*ManualError{e}, nil
	case interface{ Unwrap() []error }:
		for _, sub := range e.Unwrap() {
			m, r := ByHand(sub)
			manual, rest = append(manual, m...), append(rest, r...)
		}
	case interface{ Unwrap() error }:
		return ByHand(e.Unwrap())
	}
	return manual, rest
}

// IsDir dice si p es una carpeta.
func IsDir(p string) bool {
	info, err := os.Stat(p)
	return err == nil && info.IsDir()
}
