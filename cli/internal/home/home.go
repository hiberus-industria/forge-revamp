// Package home gestiona el centro Forge del equipo: la carpeta ~/forge (D65).
//
// Todo lo que Forge guarda en el equipo vive aquí, en una carpeta de primer
// nivel con nombre en inglés y su línea en README.md. Fuera de ~/forge solo
// van los binarios, la configuración de los harnesses, el servicio de usuario
// y, en Windows, el PATH y la entrada de «Aplicaciones instaladas».
package home

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// DirName es el nombre fijo de la carpeta en el home (no configurable, D65).
const DirName = "forge"

// Home es un centro Forge en disco.
type Home struct {
	root string
}

// DevEnv cambia la carpeta del centro. Solo para desarrollo (el daemon que
// lanza Aspire) y pruebas: no se documenta a las personas, para quienes la
// carpeta es fija (D65).
const DevEnv = "FORGE_HOME"

// Default devuelve el centro de la persona: ~/forge (%USERPROFILE%\forge en
// Windows; cada distro WSL tiene el suyo).
func Default() (Home, error) {
	if dev := os.Getenv(DevEnv); dev != "" {
		abs, err := filepath.Abs(dev)
		if err != nil {
			return Home{}, fmt.Errorf("resolve %s: %w", DevEnv, err)
		}
		return At(abs), nil
	}
	h, err := os.UserHomeDir()
	if err != nil {
		return Home{}, fmt.Errorf("resolve user home: %w", err)
	}
	return At(filepath.Join(h, DirName)), nil
}

// At devuelve un centro en una ruta concreta (tests).
func At(root string) Home { return Home{root: root} }

// Root es la carpeta del centro.
func (h Home) Root() string { return h.root }

// Telemetry contiene el diario de señales y los ficheros que los harnesses
// escriben para Forge.
func (h Home) Telemetry() string { return filepath.Join(h.root, "telemetry") }

// Logs contiene los logs del daemon, del receptor y del guardián.
func (h Home) Logs() string { return filepath.Join(h.root, "logs") }

// Diagnostics contiene las salidas de forge debug.
func (h Home) Diagnostics() string { return filepath.Join(h.root, "diagnostics") }

// Credentials es el fichero de credenciales (D64).
func (h Home) Credentials() string { return filepath.Join(h.State(), "credentials") }

// CredentialsLock serializa el refresco del token entre procesos.
func (h Home) CredentialsLock() string { return filepath.Join(h.State(), "credentials.lock") }

// DaemonLock lo retiene el daemon mientras corre: uno solo por centro.
func (h Home) DaemonLock() string { return filepath.Join(h.State(), "daemon.lock") }

// ReceiverLock lo retiene el receptor mientras corre: uno solo por centro.
func (h Home) ReceiverLock() string { return filepath.Join(h.State(), "receiver.lock") }

// ReceiverInfo lo escribe el receptor al arrancar: pid y versión.
func (h Home) ReceiverInfo() string { return filepath.Join(h.State(), "receiver.json") }

// SupervisorLock lo retiene el guardián mientras corre: uno solo por centro.
func (h Home) SupervisorLock() string { return filepath.Join(h.State(), "supervisor.lock") }

// UpdateLock lo retiene forge update (o el daemon al actualizarse solo):
// una sola actualización a la vez.
func (h Home) UpdateLock() string { return filepath.Join(h.State(), "update.lock") }

// ActivationLock lo retiene quien configura las herramientas (forge setup, forge doctor
// --fix o el daemon tras actualizarse), y el daemon mientras lee como antes de activarlas.
func (h Home) ActivationLock() string { return filepath.Join(h.State(), "activation.lock") }

// RestartSignal y StopSignal son las señales al daemon, al receptor y al guardián
// (internal/control): reiniciarse con el binario nuevo tras forge update, o
// pararse en forge uninstall.
func (h Home) RestartSignal() string { return filepath.Join(h.State(), "restart") }

// StopSignal ver RestartSignal.
func (h Home) StopSignal() string { return filepath.Join(h.State(), "stop") }

// DaemonInfo lo escribe el daemon al arrancar: pid y versión (forge update
// comprueba con él que el daemon volvió con la versión nueva).
func (h Home) DaemonInfo() string { return filepath.Join(h.State(), "daemon.json") }

// State contiene el estado interno (state.db, credenciales, lock del daemon).
func (h Home) State() string { return filepath.Join(h.root, "state") }

// StateDB es la base SQLite del CLI.
func (h Home) StateDB() string { return filepath.Join(h.State(), "state.db") }

// Config es la configuración del CLI.
func (h Home) Config() string { return filepath.Join(h.root, "config.toml") }

// Ensure crea la estructura si falta y regenera README.md. Es idempotente:
// no toca config.toml si ya existe ni nada de state/.
func (h Home) Ensure() error {
	dirs := []struct {
		path string
		perm os.FileMode
	}{
		{h.root, 0o755},
		{filepath.Join(h.Telemetry(), "vscode"), 0o755},
		{h.Logs(), 0o755},
		{h.Diagnostics(), 0o755},
		// state/ guarda credenciales: solo la persona (D64).
		{h.State(), 0o700},
	}
	for _, d := range dirs {
		if err := os.MkdirAll(d.path, d.perm); err != nil {
			return fmt.Errorf("create %s: %w", d.path, err)
		}
	}
	// MkdirAll no cambia permisos de una carpeta que ya existía.
	if err := os.Chmod(h.State(), 0o700); err != nil {
		return fmt.Errorf("restrict %s: %w", h.State(), err)
	}
	if err := os.WriteFile(filepath.Join(h.root, "README.md"), []byte(readme), 0o644); err != nil {
		return fmt.Errorf("write README.md: %w", err)
	}
	if _, err := os.Stat(h.Config()); errors.Is(err, os.ErrNotExist) {
		if err := os.WriteFile(h.Config(), []byte(defaultConfig), 0o644); err != nil {
			return fmt.Errorf("write config.toml: %w", err)
		}
	} else if err != nil {
		return fmt.Errorf("stat config.toml: %w", err)
	}
	return nil
}

const readme = `# Forge

Esta carpeta es el centro de Forge en este equipo. La genera Forge: no la
borres si quieres conservar lo que aún no se ha enviado.

Forge solo guarda y envía **metadatos** de uso de la IA (modelo, tokens, coste,
repositorio y rama). Nunca lee ni envía prompts, respuestas ni código.

| Carpeta / fichero | Qué contiene |
|---|---|
| ` + "`telemetry/`" + ` | Diario de lo que envían las herramientas de IA, ya sin textos (30 días), y los ficheros que escriben para Forge (p. ej. ` + "`vscode/copilot-chat.jsonl`" + `). |
| ` + "`logs/`" + ` | Logs del daemon, del receptor y del guardián del puerto (rotación diaria, 7 días). |
| ` + "`diagnostics/`" + ` | Salidas de ` + "`forge debug schema`" + ` y ` + "`forge debug fixtures`" + `. Revísalas antes de compartirlas. |
| ` + "`state/`" + ` | Estado interno: cola de envío, cursores, credenciales. **No lo toques.** |
| ` + "`config.toml`" + ` | Configuración del CLI. |

` + "`forge uninstall`" + ` conserva esta carpeta; ` + "`forge uninstall --purge`" + ` la borra.
`

const defaultConfig = `# Configuración del CLI de Forge.
# Las claves admitidas se documentan en docs/architecture/08-cli.md.

# Servidor de Forge (por defecto, el de Hiberus). FORGE_SERVER_URL lo cambia.
# server_url = "https://forge.devhi.com.es"

# Puerto de este equipo en el que Forge recibe la telemetría de las herramientas.
# En WSL lo elige Forge al instalarse, para que cada distro tenga el suyo.
# Si lo cambias, usa uno entre 47318 y 47418, los que Forge reconoce como suyos en la
# configuración de tus herramientas. Con otro, ejecuta forge uninstall antes de cambiarlo.
# [telemetry]
# port = 47318

# Umbrales de pausa de los recolectores (D104). Se revisan tras el primer mes.
# [collectors]
# malformed_ratio = 0.2          # fracción de registros malformados que pausa…
# malformed_min_records = 20     # …en una pasada con al menos estos registros
# active_without_data = "24h"    # fuente con actividad y sin datos durante este tiempo
# future_skew = "1h"             # margen de una fecha en el futuro
# paused_retry = "1h"            # cada cuánto se reintenta un recolector en pausa
`
