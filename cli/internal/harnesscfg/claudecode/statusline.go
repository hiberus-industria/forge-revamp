package claudecode

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/jsonc"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// Command es la orden que Forge deja en statusLine.command.
const Command = "forge statusline"

// keyStatusLine es la clave de los settings de Claude Code. Si la persona ya tenía una
// statusline, se guarda en el centro Forge, y forge statusline la ejecuta y añade su
// segmento al final: la envuelve, no la sustituye (D33).
const keyStatusLine = "statusLine"

// PreviousPath es donde Forge guarda la statusline anterior de la persona,
// dentro de ~/forge/state.
func PreviousPath(forgeHome string) string {
	return filepath.Join(forgeHome, "state", "claude-statusline.json")
}

// previous es la statusline que había antes de Forge.
type previous struct {
	// StatusLine es el valor original de statusLine (null si no había).
	StatusLine json.RawMessage `json:"statusLine"`
}

// IsForge dice si una orden de statusline es la de Forge (también con la ruta
// del binario delante).
func IsForge(command string) bool {
	c := strings.TrimSpace(strings.Trim(strings.TrimSpace(command), `"'`))
	for _, suffix := range []string{"forge statusline", "forge.exe statusline", `forge" statusline`, `forge.exe" statusline`} {
		if c == suffix || strings.HasSuffix(c, "/"+suffix) || strings.HasSuffix(c, `\`+suffix) {
			return true
		}
	}
	return false
}

// ApplyStatusline deja solo la statusline de Forge, sin la telemetría.
func ApplyStatusline(e harnesscfg.Env) (changed bool, err error) {
	return edit(e, func(d, _ *jsonc.Doc) error { return setStatusline(e, d) })
}

// hasStatusline dice si la statusline es la de Forge.
func hasStatusline(d *jsonc.Doc) bool { return IsForge(d.Text(keyStatusLine, "command")) }

// setStatusline pone la de Forge. Conserva padding y lo que no sea la orden. La de la
// persona se guarda antes de tocar los settings: si algo falla después, no la pierde.
func setStatusline(e harnesscfg.Env, d *jsonc.Doc) error {
	if hasStatusline(d) {
		return nil
	}
	mine, _ := d.Get(keyStatusLine)
	raw, err := json.Marshal(mine)
	if err != nil {
		return fmt.Errorf("encode previous statusline: %w", err)
	}
	data, err := json.Marshal(previous{StatusLine: raw})
	if err != nil {
		return fmt.Errorf("encode previous statusline: %w", err)
	}
	if err := textfile.WriteAtomic(PreviousPath(e.ForgeHome), data, 0o600); err != nil {
		return err
	}
	if _, ok := mine.(map[string]any); !ok { // un valor que no es objeto se sustituye
		return d.Set(map[string]string{"type": "command", "command": Command}, keyStatusLine)
	}
	return errors.Join(d.Set("command", keyStatusLine, "type"), d.Set(Command, keyStatusLine, "command"))
}

// undoStatusline deja la que había antes de Forge, o ninguna.
func undoStatusline(e harnesscfg.Env, d, original *jsonc.Doc) error {
	if !hasStatusline(d) {
		return nil
	}
	p, found, err := readPrevious(PreviousPath(e.ForgeHome))
	if err != nil {
		p, found = previous{}, false // roto, como si no estuviera: queda la copia de seguridad
	}
	var saved any
	_ = json.Unmarshal(p.StatusLine, &saved) // null si no había
	// La copia de seguridad la tiene con su formato, salvo que la persona la haya cambiado
	// después de instalar Forge.
	if copied, _ := original.Get(keyStatusLine); !found || reflect.DeepEqual(copied, saved) {
		d.Restore(original, keyStatusLine)
		return nil
	}
	if saved == nil {
		d.Delete(keyStatusLine)
		return nil
	}
	return d.Set(p.StatusLine, keyStatusLine)
}

// Previous es la orden de la statusline anterior a Forge; "" si no había o no
// era de tipo command.
func Previous(prevPath string) (string, error) {
	p, _, err := readPrevious(prevPath)
	if err != nil {
		return "", err
	}
	var sl struct {
		Type    string `json:"type"`
		Command string `json:"command"`
	}
	if len(p.StatusLine) == 0 || json.Unmarshal(p.StatusLine, &sl) != nil {
		return "", nil
	}
	if sl.Type != "" && sl.Type != "command" {
		return "", nil
	}
	if IsForge(sl.Command) {
		return "", nil // nunca se encadena consigo misma
	}
	return sl.Command, nil
}

func readPrevious(prevPath string) (p previous, found bool, err error) {
	raw, err := os.ReadFile(prevPath)
	if errors.Is(err, fs.ErrNotExist) {
		return p, false, nil
	}
	if err != nil {
		return p, false, fmt.Errorf("read %s: %w", prevPath, err)
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return p, false, fmt.Errorf("parse %s: %w", prevPath, err)
	}
	return p, true, nil
}

// StatuslineFinding comprueba que la statusline de Forge sigue puesta.
func StatuslineFinding(e harnesscfg.Env) harnesscfg.Finding {
	f := harnesscfg.Finding{ID: "claude_code.statusline", Title: "Claude Code: statusline"}
	d, _, err := read(e)
	manual, unreadable := errors.AsType[*harnesscfg.ManualError](err)
	switch {
	case unreadable:
		f.Status, f.Code = harnesscfg.CheckWarn, "statusline_unreadable"
		f.Detail, f.Fix = "Claude Code no aplica nada de lo que dice su settings.json, tampoco la statusline de Forge.", manual.Help()
	case err != nil:
		f.Status, f.Code = harnesscfg.CheckWarn, "statusline_unreadable"
		f.Detail = "No se pueden leer los settings de Claude Code: " + err.Error()
		f.Fix = "Revisa " + SettingsPath(e)
	case !hasStatusline(d):
		f.Status, f.Code, f.Fixable = harnesscfg.CheckWarn, "statusline_missing", true
		f.Detail = "La statusline de Forge no está en " + SettingsPath(e) + ": no verás la tarea ni los avisos en Claude Code."
		f.Fix = "forge doctor --fix"
	default:
		f.Status = harnesscfg.CheckOK
		f.Detail = "Puesta en " + SettingsPath(e) + "."
	}
	return f
}
