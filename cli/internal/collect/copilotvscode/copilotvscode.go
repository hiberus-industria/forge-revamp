// Package copilotvscode traduce el fichero OTEL de Copilot Chat en VS Code a
// UsageEvent v1 (04 § Copilot en VS Code, D60, D65, D89, D104, D107, D109,
// D111).
//
// Fuente: ~/forge/telemetry/vscode/copilot-chat.jsonl, que escribe el
// exportador a fichero del extension host (harnesscfg/vscode lo activa). No
// es OTLP: cada línea es un span, un log o una métrica serializados por el
// SDK. Solo cuentan los spans "chat" (una llamada al modelo); los
// "invoke_agent" dan el contexto del turno (rama, sesión) y los logs repiten
// tokens, así que se ignoran.
//
// Un turno es una traza y su invoke_agent raíz se escribe al final, después
// de sus chat. Las llamadas de una traza abierta se retienen (el cursor no
// pasa de la primera) hasta que llega la raíz o la traza lleva StaleAfter sin
// cerrarse.
//
// Solo se leen los atributos de una lista blanca (principio 7, D4): con
// captureContent=false el fichero sigue llevando texto en otros atributos.
package copilotvscode

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/semver"
)

// Kind es el tool.kind de Copilot en VS Code.
const Kind = "copilot_vscode"

// ParserRev es la revisión del parser (D56).
const ParserRev = 1

// Valores por defecto del recolector.
const (
	// StaleAfter: una traza sin su invoke_agent raíz durante este tiempo se
	// da por cortada (VS Code cerrado a mitad de turno) y se emite sin él.
	StaleAfter = 30 * time.Minute
	// TruncateSize: el fichero se trunca a partir de este tamaño (D65).
	TruncateSize = 20 << 20
	// TruncateIdle: y si lleva este tiempo sin escribirse.
	TruncateIdle = 5 * time.Minute
)

// tested es el rango de versiones de Copilot Chat de los fixtures (D104).
var tested = collect.VersionRange{Min: "0.78.0", Max: "0.78.0"}

// Collector lee el fichero OTEL de VS Code.
type Collector struct {
	Range        collect.VersionRange
	StaleAfter   time.Duration
	TruncateSize int64
	TruncateIdle time.Duration
	Now          func() time.Time
	// StorageRoots sustituye las carpetas workspaceStorage de VS Code
	// (tests). nil = las del sistema.
	StorageRoots func(env collect.Env) []string
	// VersionFiles sustituye los package.json de Copilot Chat (tests).
	VersionFiles func(env collect.Env) []string
	// BeforeTruncate se llama entre la comprobación del fichero y el truncado
	// (tests: simula una escritura de VS Code en ese instante). nil = nada.
	BeforeTruncate func()

	mu      sync.Mutex
	folders map[string]string // chat_session_id → carpeta (ruta local)
}

// New crea el recolector con los valores por defecto.
func New() *Collector {
	return &Collector{
		Range: tested, StaleAfter: StaleAfter, TruncateSize: TruncateSize, TruncateIdle: TruncateIdle,
		Now: time.Now, StorageRoots: storageRoots, VersionFiles: versionFiles,
	}
}

// Kind identifica al recolector.
func (c *Collector) Kind() string { return Kind }

// Tested es el rango con fixtures.
func (c *Collector) Tested() collect.VersionRange { return c.Range }

// File es la ruta del fichero OTEL dentro del centro Forge (D65).
func File(forgeHome string) string {
	return filepath.Join(forgeHome, "telemetry", "vscode", "copilot-chat.jsonl")
}

// Detect lo da por instalado si existe el fichero (VS Code ya ha escrito en
// él). La versión es la más alta de Copilot Chat instalada; cada evento lleva
// la de su span (service.version) si viene.
func (c *Collector) Detect(env collect.Env) harnesscfg.Detection {
	p := File(env.ForgeHome)
	if info, err := os.Stat(p); err != nil || !info.Mode().IsRegular() {
		return harnesscfg.Detection{}
	}
	return harnesscfg.Detection{Installed: true, Version: c.installedVersion(env), Paths: []string{p}}
}

// installedVersion lee "version" de los package.json de Copilot Chat
// (integrado en VS Code o instalado del marketplace) y se queda la más alta.
func (c *Collector) installedVersion(env collect.Env) string {
	files := versionFiles
	if c.VersionFiles != nil {
		files = c.VersionFiles
	}
	best := ""
	for _, p := range files(env) {
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		var pkg struct {
			Version string `json:"version"`
		}
		if json.Unmarshal(raw, &pkg) != nil || pkg.Version == "" {
			continue
		}
		if cmp, ok := semver.Compare(pkg.Version, best); best == "" || (ok && cmp > 0) {
			best = pkg.Version
		}
	}
	return best
}

// versionFiles son los package.json de Copilot Chat posibles en este equipo.
func versionFiles(env collect.Env) []string {
	h := env.UserHome
	var globs []string
	switch env.GOOS {
	case "windows":
		for _, base := range []string{
			filepath.Join(env.Env("LOCALAPPDATA"), "Programs", "Microsoft VS Code"),
			filepath.Join(env.Env("ProgramFiles"), "Microsoft VS Code"),
		} {
			globs = append(globs,
				filepath.Join(base, "resources", "app", "extensions", "copilot", "package.json"),
				filepath.Join(base, "*", "resources", "app", "extensions", "copilot", "package.json"))
		}
	case "darwin":
		for _, app := range []string{"/Applications", filepath.Join(h, "Applications")} {
			globs = append(globs, filepath.Join(app, "Visual Studio Code.app", "Contents", "Resources", "app", "extensions", "copilot", "package.json"))
		}
	default:
		globs = append(globs,
			"/usr/share/code/resources/app/extensions/copilot/package.json",
			"/snap/code/current/usr/share/code/resources/app/extensions/copilot/package.json",
			filepath.Join(h, ".vscode-server", "bin", "*", "extensions", "copilot", "package.json"),
			filepath.Join(h, ".vscode-server", "cli", "servers", "*", "server", "extensions", "copilot", "package.json"),
			filepath.Join(h, ".vscode-server", "extensions", "github.copilot-chat-*", "package.json"))
	}
	globs = append(globs, filepath.Join(h, ".vscode", "extensions", "github.copilot-chat-*", "package.json"))
	var out []string
	for _, g := range globs {
		m, _ := filepath.Glob(g)
		out = append(out, m...)
	}
	return out
}

// storageRoots son las carpetas workspaceStorage de VS Code de la persona.
// En WSL, además las de Windows: con Remote-WSL las sesiones se guardan en el
// lado Windows (comprobado en P1.5).
func storageRoots(env collect.Env) []string {
	var users []string
	switch env.GOOS {
	case "windows":
		users = []string{filepath.Join(env.Env("APPDATA"), "Code", "User"), filepath.Join(env.Env("APPDATA"), "Code - Insiders", "User")}
	case "darwin":
		base := filepath.Join(env.UserHome, "Library", "Application Support")
		users = []string{filepath.Join(base, "Code", "User"), filepath.Join(base, "Code - Insiders", "User")}
	default:
		base := env.Env("XDG_CONFIG_HOME")
		if base == "" {
			base = filepath.Join(env.UserHome, ".config")
		}
		users = []string{filepath.Join(base, "Code", "User"), filepath.Join(base, "Code - Insiders", "User")}
		if env.Env("WSL_DISTRO_NAME") != "" {
			for _, app := range []string{"Code", "Code - Insiders"} {
				m, _ := filepath.Glob(filepath.Join("/mnt", "*", "Users", "*", "AppData", "Roaming", app, "User"))
				users = append(users, m...)
			}
		}
	}
	out := make([]string, 0, len(users))
	for _, u := range users {
		out = append(out, filepath.Join(u, "workspaceStorage"))
	}
	return out
}

// folder devuelve la carpeta local del workspace de una sesión de chat:
// workspaceStorage/<hash>/chatSessions/<id>.jsonl → workspace.json del mismo
// <hash>. Solo se mira el nombre del fichero de la sesión y workspace.json,
// nunca el contenido de la sesión. "" si no se encuentra (ventana vacía) o es
// remota fuera de este equipo.
func (c *Collector) folder(env collect.Env, sessionID string) string {
	if sessionID == "" || strings.ContainsAny(sessionID, `/\*?[`) {
		return ""
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if f, ok := c.folders[sessionID]; ok {
		return f
	}
	roots := storageRoots
	if c.StorageRoots != nil {
		roots = c.StorageRoots
	}
	for _, root := range roots(env) {
		m, _ := filepath.Glob(filepath.Join(root, "*", "chatSessions", sessionID+".json*"))
		for _, p := range m {
			ws := filepath.Join(filepath.Dir(filepath.Dir(p)), "workspace.json")
			raw, err := os.ReadFile(ws)
			if err != nil {
				continue
			}
			var w struct {
				Folder string `json:"folder"`
			}
			if json.Unmarshal(raw, &w) != nil {
				continue
			}
			f := LocalPath(env, w.Folder)
			if c.folders == nil {
				c.folders = map[string]string{}
			}
			c.folders[sessionID] = f
			return f
		}
	}
	return ""
}
