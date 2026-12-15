package claudecode

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// La ventana de contexto real de una sesión (D173): el transcript no distingue
// la variante de 1M (F018), pero el JSON que Claude Code pasa a la statusline
// sí trae context_window.context_window_size. forge statusline la anota por
// sesión en ~/forge/state/claude-context/<sesión>.json (solo el tamaño y el
// modelo, nada más del JSON, D4) y el recolector la pone como contextLimit.

// windowsDir es la carpeta de las ventanas dentro de ~/forge.
func windowsDir(forgeHome string) string {
	return filepath.Join(forgeHome, "state", "claude-context")
}

// windowKeep es cuánto se guarda la ventana de una sesión sin uso.
const windowKeep = 30 * 24 * time.Hour

// Window es la ventana de contexto de una sesión y el modelo con el que se vio.
type Window struct {
	Size  int    `json:"size"`
	Model string `json:"model"`
}

// sessionName admite solo ids de sesión con forma de nombre de fichero.
var sessionName = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

// SaveWindow anota la ventana de una sesión si cambió. Barato: lee un fichero
// pequeño y solo escribe si es distinto.
func SaveWindow(forgeHome, sessionID string, w Window) error {
	w.Model = baseModel(w.Model)
	if !sessionName.MatchString(sessionID) || w.Size <= 0 || w.Model == "" {
		return nil
	}
	p := filepath.Join(windowsDir(forgeHome), sessionID+".json")
	raw, err := json.Marshal(w)
	if err != nil {
		return fmt.Errorf("encode context window: %w", err)
	}
	if old, err := os.ReadFile(p); err == nil && string(old) == string(raw) {
		return nil
	}
	return textfile.WriteAtomic(p, raw, 0o600)
}

// windows lee las ventanas anotadas por sesión y borra las de sesiones sin
// uso en un mes.
func windows(forgeHome string, now time.Time) (map[string]Window, error) {
	dir := windowsDir(forgeHome)
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return map[string]Window{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("list context windows: %w", err)
	}
	out := map[string]Window{}
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || filepath.Ext(name) != ".json" {
			continue
		}
		p := filepath.Join(dir, name)
		if info, err := e.Info(); err == nil && now.Sub(info.ModTime()) > windowKeep {
			_ = os.Remove(p)
			continue
		}
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		var w Window
		if json.Unmarshal(raw, &w) != nil || w.Size <= 0 {
			continue
		}
		out[name[:len(name)-len(".json")]] = w
	}
	return out, nil
}

// contextLimitFor es el contextLimit de una llamada: la ventana anotada de su
// sesión si es del mismo modelo (un subagente con otro modelo no la usa).
func contextLimitFor(ws map[string]Window, sessionID, model string) *int {
	w, ok := ws[sessionID]
	if !ok || w.Model != baseModel(model) {
		return nil
	}
	n := w.Size
	return &n
}

// baseModel quita el sufijo de variante que la statusline puede añadir al id
// del modelo (`claude-opus-5-5[1m]`): el transcript lleva el id sin él.
func baseModel(m string) string {
	if i := strings.IndexByte(m, '['); i > 0 {
		m = m[:i]
	}
	return strings.TrimSpace(m)
}
