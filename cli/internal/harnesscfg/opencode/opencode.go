// Package opencode instala el plugin de Forge en opencode v2 (08-cli §
// Configuración de harnesses, D33): un toast con la tarea a la que va el uso,
// los días sin confirmar y los recolectores en pausa. Es una carpeta
// <config>/plugins/forge/ con tui.js (API de plugins v2: export default {id,
// setup(ctx)}, ctx.ui.toast.show; sonda «opencode plugin», 2.4.3). El plugin
// no lee nada de opencode: lanza forge context --json y enseña lo que dice.
package opencode

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// PluginDir es la carpeta del plugin: configBase es XDG_CONFIG_HOME o
// ~/.config (también en Windows y macOS, como opencode).
func PluginDir(configBase string) string {
	return filepath.Join(configBase, "opencode", "plugins", "forge")
}

// pluginFile es el módulo de la TUI.
func pluginFile(dir string) string { return filepath.Join(dir, "tui.js") }

// marker identifica el fichero como de Forge (Remove solo borra el suyo).
const marker = "// Plugin de Forge para opencode (lo instala forge setup)."

// Source es el contenido de tui.js para el binario forgeExe.
func Source(forgeExe string) string {
	exe, _ := json.Marshal(forgeExe) // una cadena JSON es un literal JS válido
	return strings.ReplaceAll(pluginJS, "__FORGE_EXE__", string(exe))
}

// Apply instala o actualiza el plugin. changed dice si escribió.
func Apply(dir, forgeExe string) (changed bool, err error) {
	want := Source(forgeExe)
	p := pluginFile(dir)
	if cur, err := os.ReadFile(p); err == nil && string(cur) == want {
		return false, nil
	} else if err == nil && !strings.HasPrefix(string(cur), marker) {
		return false, fmt.Errorf("%s exists and is not Forge's plugin: not overwritten", p)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return false, fmt.Errorf("create %s: %w", dir, err)
	}
	return true, textfile.WriteAtomic(p, []byte(want), 0o644)
}

// Check dice si el plugin está instalado y al día.
func Check(dir, forgeExe string) bool {
	cur, err := os.ReadFile(pluginFile(dir))
	return err == nil && string(cur) == Source(forgeExe)
}

// Remove quita el plugin de Forge (solo si es el suyo).
func Remove(dir string) (bool, error) {
	p := pluginFile(dir)
	cur, err := os.ReadFile(p)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("read %s: %w", p, err)
	}
	if !strings.HasPrefix(string(cur), marker) {
		return false, nil
	}
	if err := os.Remove(p); err != nil {
		return false, fmt.Errorf("remove %s: %w", p, err)
	}
	_ = os.Remove(dir) // solo si quedó vacía
	return true, nil
}

// pluginJS es el plugin. Avisa al arrancar la TUI y, tras cada turno
// (session.idle), solo si el aviso cambió. Sin forge, sin respuesta o con un
// JSON inesperado no enseña nada.
const pluginJS = marker + `
// Solo lanza ` + "`forge context --json`" + `: no lee ni envía nada de opencode.
import { execFile } from "node:child_process"

const FORGE = __FORGE_EXE__

const variants = { blocked: "warning", paused: "warning", reminder: "info", unresolved: "info", target: "info" }

export default {
  id: "forge",
  setup(ctx) {
    let last = ""
    const show = () =>
      execFile(FORGE, ["context", "--json"], { timeout: 3000, windowsHide: true }, (err, out) => {
        if (err) return
        let r
        try {
          r = JSON.parse(out)
        } catch {
          return
        }
        const segs = (r && Array.isArray(r.segments) ? r.segments : []).filter((s) => s.kind !== "context")
        const message = segs.map((s) => s.text).join("\n")
        if (!message || message === last) return
        last = message
        const warn = segs.some((s) => variants[s.kind] === "warning")
        ctx.ui.toast.show({ title: "Forge", message, variant: warn ? "warning" : "info", duration: 6000 })
      })
    show()
    const off = ctx.data && typeof ctx.data.on === "function" ? ctx.data.on("session.idle", show) : undefined
    return () => {
      if (typeof off === "function") off()
    }
  },
}
`
