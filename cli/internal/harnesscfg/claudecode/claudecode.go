// Package claudecode configura la statusline de Claude Code para que muestre
// el segmento de Forge (08-cli § Configuración de harnesses, D33):
// ~/.claude/settings.json → statusLine: {type: "command", command: "forge
// statusline"}. Si la persona ya tenía una statusline, se guarda en el centro
// Forge y forge statusline la ejecuta y añade su segmento al final (la
// envuelve, no la sustituye). Al desinstalar se restaura la suya.
//
// Los cambios son mínimos e idempotentes: sin cambios no se escribe nada; con
// cambios, primero una copia de seguridad del original anterior a Forge y
// luego una escritura atómica que conserva los permisos, el orden y el
// formato del resto del fichero.
package claudecode

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/tailscale/hujson"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// Command es la orden que Forge deja en statusLine.command.
const Command = "forge statusline"

// keyStatusLine es la clave de los settings de Claude Code.
const keyStatusLine = "statusLine"

// SettingsPath son los settings de usuario de Claude Code: configDir es
// CLAUDE_CONFIG_DIR o ~/.claude.
func SettingsPath(configDir string) string { return filepath.Join(configDir, "settings.json") }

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

// Apply deja la statusline de Forge en los settings (path). Si había otra, la
// guarda en prevPath para encadenarla; si ya es la de Forge, no hace nada.
// Conserva padding y lo que no sea la orden. Un JSON inválido es un error y
// no se toca.
func Apply(path, prevPath string) (changed bool, err error) {
	t, v, obj, err := load(path)
	if err != nil {
		return false, err
	}
	cur, found := member(obj, keyStatusLine)
	if found && isForgeValue(cur) {
		return false, nil
	}
	// La anterior se guarda antes de tocar los settings: si algo falla
	// después, la persona no pierde la suya.
	prevRaw := json.RawMessage("null")
	if found {
		prevRaw = json.RawMessage(hujson.Value{Value: cur}.Pack())
		if std, err := hujson.Standardize(prevRaw); err == nil {
			prevRaw = std
		}
	}
	if err := savePrevious(prevPath, prevRaw); err != nil {
		return false, err
	}
	next, err := forgeValue(prevRaw)
	if err != nil {
		return false, err
	}
	setMember(obj, keyStatusLine, next, newlineOf(t.Data))
	return true, t.Save(v.Pack())
}

// Check dice si los settings tienen la statusline de Forge.
func Check(path string) (bool, error) {
	_, _, obj, err := load(path)
	if err != nil {
		return false, err
	}
	cur, found := member(obj, keyStatusLine)
	return found && isForgeValue(cur), nil
}

// Remove quita la statusline de Forge y deja la que había antes (o ninguna).
// Si la statusline ya no es la de Forge, no la toca. changed dice si escribió.
func Remove(path, prevPath string) (changed bool, err error) {
	if _, err := os.Stat(path); errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	t, v, obj, err := load(path)
	if err != nil {
		return false, err
	}
	cur, found := member(obj, keyStatusLine)
	if !found || !isForgeValue(cur) {
		return false, nil
	}
	prev, err := readPrevious(prevPath)
	if err != nil {
		return false, err
	}
	if len(prev.StatusLine) == 0 || string(prev.StatusLine) == "null" {
		deleteMember(obj, keyStatusLine)
	} else {
		pv, err := hujson.Parse(prev.StatusLine)
		if err != nil {
			return false, fmt.Errorf("parse previous statusline: %w", err)
		}
		setMember(obj, keyStatusLine, pv.Value, newlineOf(t.Data))
	}
	if err := t.Save(v.Pack()); err != nil {
		return false, err
	}
	if err := os.Remove(prevPath); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return true, fmt.Errorf("remove %s: %w", prevPath, err)
	}
	return true, nil
}

// Previous es la orden de la statusline anterior a Forge; "" si no había o no
// era de tipo command.
func Previous(prevPath string) (string, error) {
	p, err := readPrevious(prevPath)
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

func load(path string) (textfile.File, *hujson.Value, *hujson.Object, error) {
	t, err := textfile.Load(path, 0o644)
	if err != nil {
		return t, nil, nil, err
	}
	src := bytes.TrimPrefix(t.Data, []byte{0xEF, 0xBB, 0xBF})
	if len(bytes.TrimSpace(src)) == 0 {
		src = []byte("{}\n")
	}
	v, err := hujson.Parse(src)
	if err != nil {
		return t, nil, nil, fmt.Errorf("parse Claude Code settings %s: %w", t.Path, err)
	}
	obj, ok := v.Value.(*hujson.Object)
	if !ok {
		return t, nil, nil, fmt.Errorf("parse Claude Code settings %s: top-level value is not an object", t.Path)
	}
	return t, &v, obj, nil
}

func savePrevious(prevPath string, raw json.RawMessage) error {
	data, err := json.Marshal(previous{StatusLine: raw})
	if err != nil {
		return fmt.Errorf("encode previous statusline: %w", err)
	}
	return textfile.WriteAtomic(prevPath, data, 0o600)
}

func readPrevious(prevPath string) (previous, error) {
	raw, err := os.ReadFile(prevPath)
	if errors.Is(err, fs.ErrNotExist) {
		return previous{}, nil
	}
	if err != nil {
		return previous{}, fmt.Errorf("read %s: %w", prevPath, err)
	}
	var p previous
	if err := json.Unmarshal(raw, &p); err != nil {
		return previous{}, fmt.Errorf("parse %s: %w", prevPath, err)
	}
	return p, nil
}

// forgeValue es el statusLine de Forge: el de la persona con la orden de
// Forge (conserva padding y demás campos).
func forgeValue(prev json.RawMessage) (hujson.ValueTrimmed, error) {
	fields := map[string]any{}
	if len(prev) > 0 && string(prev) != "null" {
		_ = json.Unmarshal(prev, &fields) // un valor que no es objeto se sustituye
	}
	fields["type"] = "command"
	fields["command"] = Command
	raw, err := json.Marshal(fields)
	if err != nil {
		return nil, fmt.Errorf("encode statusline: %w", err)
	}
	v, err := hujson.Parse(raw)
	if err != nil {
		return nil, fmt.Errorf("encode statusline: %w", err)
	}
	return v.Value, nil
}

func isForgeValue(v hujson.ValueTrimmed) bool {
	std, err := hujson.Standardize(hujson.Value{Value: v}.Pack())
	if err != nil {
		return false
	}
	var sl struct {
		Command string `json:"command"`
	}
	return json.Unmarshal(std, &sl) == nil && IsForge(sl.Command)
}

func newlineOf(data []byte) string {
	if bytes.Contains(data, []byte("\r\n")) {
		return "\r\n"
	}
	return "\n"
}

func memberName(m *hujson.ObjectMember) string {
	lit, ok := m.Name.Value.(hujson.Literal)
	if !ok {
		return ""
	}
	return lit.String()
}

// member es el valor efectivo de key (el último si se repite).
func member(obj *hujson.Object, key string) (hujson.ValueTrimmed, bool) {
	var out hujson.ValueTrimmed
	found := false
	for i := range obj.Members {
		if memberName(&obj.Members[i]) == key {
			out, found = obj.Members[i].Value.Value, true
		}
	}
	return out, found
}

// setMember cambia el valor de key (todas sus apariciones) o lo añade al
// final con el sangrado del resto.
func setMember(obj *hujson.Object, key string, value hujson.ValueTrimmed, newline string) {
	found := false
	for i := range obj.Members {
		if memberName(&obj.Members[i]) == key {
			obj.Members[i].Value.Value = value
			found = true
		}
	}
	if found {
		return
	}
	indent := "  "
	if n := len(obj.Members); n > 0 {
		first := string(obj.Members[0].Name.BeforeExtra)
		if i := strings.LastIndex(first, "\n"); i >= 0 {
			indent = first[i+1:]
		}
		last := &obj.Members[n-1]
		if last.Value.AfterExtra == nil {
			last.Value.AfterExtra = hujson.Extra{}
		}
	}
	tail := string(obj.AfterExtra)
	if !strings.Contains(tail, "\n") {
		tail = newline
	}
	obj.Members = append(obj.Members, hujson.ObjectMember{
		Name:  hujson.Value{BeforeExtra: hujson.Extra(newline + indent), Value: hujson.String(key)},
		Value: hujson.Value{BeforeExtra: hujson.Extra(" "), Value: value},
	})
	obj.AfterExtra = hujson.Extra(tail)
}

func deleteMember(obj *hujson.Object, key string) {
	kept := obj.Members[:0]
	for i := range obj.Members {
		if memberName(&obj.Members[i]) != key {
			kept = append(kept, obj.Members[i])
		}
	}
	obj.Members = kept
}
