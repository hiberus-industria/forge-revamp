// Package opencode configura opencode v2: la telemetría, con una variable de su servicio
// (12-telemetry.md § Activación), y el plugin de Forge (08-cli.md § Configuración de
// harnesses, D33). Además encuentra su binario y pregunta con él a su servicio (Service).
package opencode

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// El plugin es un toast con la tarea a la que va el uso, los días sin confirmar y los
// recolectores en pausa. Es una carpeta plugins/forge/ con tui.js (API de plugins v2:
// export default {id, setup(ctx)}, ctx.ui.toast.show; sonda «opencode plugin», 2.4.3). No
// lee nada de opencode: lanza forge context --json y enseña lo que dice.

// PluginDir es la carpeta del plugin en la configuración global de opencode, que está en
// ~/.config también en Windows y macOS.
func PluginDir(e harnesscfg.Env) string {
	return filepath.Join(configDir(e), "plugins", "forge")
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

// ApplyPlugin instala o actualiza solo el plugin, sin la telemetría.
func ApplyPlugin(e harnesscfg.Env) (changed bool, err error) {
	c, err := applyPlugin(e)
	return len(c.Files) > 0, err
}

func applyPlugin(e harnesscfg.Env) (harnesscfg.Change, error) {
	if err := e.Valid(); err != nil {
		return harnesscfg.Change{}, err
	}
	dir, want := PluginDir(e), Source(e.ForgeCommand())
	p := pluginFile(dir)
	if cur, err := os.ReadFile(p); err == nil && string(cur) == want {
		return harnesscfg.Change{}, nil
	} else if err == nil && !strings.HasPrefix(string(cur), marker) {
		return harnesscfg.Change{}, fmt.Errorf("%s exists and is not Forge's plugin: not overwritten", p)
	}
	if err := textfile.WriteAtomic(p, []byte(want), 0o644); err != nil {
		return harnesscfg.Change{}, err
	}
	return harnesscfg.Change{Files: []string{dir}}, nil
}

// removePlugin quita el plugin de Forge (solo si es el suyo).
func removePlugin(e harnesscfg.Env) (harnesscfg.Change, error) {
	dir := PluginDir(e)
	p := pluginFile(dir)
	cur, err := os.ReadFile(p)
	if errors.Is(err, fs.ErrNotExist) {
		return harnesscfg.Change{}, nil
	}
	if err != nil {
		return harnesscfg.Change{}, fmt.Errorf("read %s: %w", p, err)
	}
	if !strings.HasPrefix(string(cur), marker) {
		return harnesscfg.Change{}, nil
	}
	if err := os.Remove(p); err != nil {
		return harnesscfg.Change{}, fmt.Errorf("remove %s: %w", p, err)
	}
	_ = os.Remove(dir) // solo si quedó vacía
	return harnesscfg.Change{Files: []string{dir}}, nil
}

// PluginFinding comprueba que el plugin está instalado y al día.
func PluginFinding(e harnesscfg.Env) harnesscfg.Finding {
	f := harnesscfg.Finding{ID: "opencode.plugin", Title: "opencode: plugin de Forge"}
	dir := PluginDir(e)
	if cur, err := os.ReadFile(pluginFile(dir)); err == nil && string(cur) == Source(e.ForgeCommand()) {
		f.Status, f.Detail = harnesscfg.CheckOK, "Instalado en "+dir+"."
		return f
	}
	f.Status, f.Code, f.Fixable = harnesscfg.CheckWarn, "plugin_missing", true
	f.Detail = "El plugin de Forge no está (o no está al día) en " + dir + ": no verás avisos en opencode."
	f.Fix = "forge doctor --fix"
	return f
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
