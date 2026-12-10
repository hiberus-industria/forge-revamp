package vscode

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"strings"

	"github.com/tailscale/hujson"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
)

// RemoveSettings deshace ApplySettings (forge uninstall): quita solo lo que
// puso Forge. Una clave con el valor de Forge vuelve al valor que tenía en la
// copia de seguridad (el original anterior a Forge) o, si allí no estaba, se
// borra; una clave que la persona cambió después se queda. La copia de
// seguridad no se toca. Sin cambios no escribe (changed = false).
func RemoveSettings(path, outfile string) (changed bool, err error) {
	t, err := textfile.Load(path, 0o644)
	if err != nil || !t.Exists {
		return false, err
	}
	bom, src := splitBOM(t.Data)
	v, err := parseSettings(src)
	if err != nil {
		return false, fmt.Errorf("parse VS Code settings %s: %w", t.Path, err)
	}
	obj, ok := v.Value.(*hujson.Object)
	if !ok {
		return false, fmt.Errorf("VS Code settings %s: top-level value is not an object", t.Path)
	}
	before := original(t.Path + BackupSuffix)
	for _, s := range wanted(outfile) {
		prev, hadIt := before[s.key]
		for i := len(obj.Members) - 1; i >= 0; i-- {
			m := &obj.Members[i]
			if memberName(m) != s.key || !sameJSON(m.Value.Value, s.value) {
				continue
			}
			switch {
			case hadIt && sameJSON(prev, s.value):
				// Ya lo tenía así antes de Forge.
			case hadIt:
				m.Value.Value = prev
				changed = true
			default:
				removeMember(obj, i)
				changed = true
			}
		}
	}
	if !changed {
		return false, nil
	}
	return true, textfile.WriteAtomic(t.Path, append(bom, v.Pack()...), t.Perm)
}

// original son los valores de la copia de seguridad (el fichero anterior a
// Forge). Sin copia, o ilegible, vacío: lo de Forge se borra.
func original(backup string) map[string]hujson.ValueTrimmed {
	out := map[string]hujson.ValueTrimmed{}
	data, err := os.ReadFile(backup)
	if err != nil {
		return out
	}
	_, src := splitBOM(data)
	v, err := parseSettings(src)
	if err != nil {
		return out
	}
	obj, ok := v.Value.(*hujson.Object)
	if !ok {
		return out
	}
	for i := range obj.Members {
		out[memberName(&obj.Members[i])] = obj.Members[i].Value.Value // la última gana
	}
	return out
}

// removeMember quita el miembro i conservando el formato: si era el último,
// el nuevo último hereda su coma final (o su falta). Lo que tuviera delante
// en líneas anteriores (un comentario tras la coma del miembro previo, o en
// su propia línea) no se pierde: pasa al siguiente miembro o al final. Su
// salto de línea y su sangrado se van con él.
func removeMember(obj *hujson.Object, i int) {
	m := obj.Members[i]
	last := i == len(obj.Members)-1
	obj.Members = append(obj.Members[:i], obj.Members[i+1:]...)
	kept := string(m.Name.BeforeExtra)
	if j := strings.LastIndexByte(kept, '\n'); j >= 0 {
		kept = strings.TrimSuffix(kept[:j], "\r")
	}
	if strings.TrimSpace(kept) != "" {
		if last {
			obj.AfterExtra = append(hujson.Extra(kept), obj.AfterExtra...)
		} else {
			next := &obj.Members[i].Name
			next.BeforeExtra = append(hujson.Extra(kept), next.BeforeExtra...)
		}
	}
	if last && len(obj.Members) > 0 {
		obj.Members[len(obj.Members)-1].Value.AfterExtra = m.Value.AfterExtra
	}
	if len(obj.Members) == 0 && strings.TrimSpace(string(obj.AfterExtra)) == "" {
		obj.AfterExtra = nil // {} como estaba
	}
}

// RemoveServerEnv quita el bloque de Forge de server-env-setup. Si el
// fichero solo tenía el bloque y no hay copia de seguridad (lo creó Forge),
// se borra. Sin fichero o sin bloque no hace nada.
func RemoveServerEnv(path string) (changed bool, err error) {
	t, err := textfile.Load(path, 0o644)
	if err != nil || !t.Exists {
		return false, err
	}
	next, err := markers.WithoutBlock(t.Data)
	if err != nil {
		return false, fmt.Errorf("VS Code server-env-setup %s: %w", t.Path, err)
	}
	if bytes.Equal(next, t.Data) {
		return false, nil
	}
	if len(bytes.TrimSpace(next)) == 0 {
		if _, err := os.Stat(t.Path + BackupSuffix); errors.Is(err, fs.ErrNotExist) {
			if err := os.Remove(t.Path); err != nil {
				return false, fmt.Errorf("remove %s: %w", t.Path, err)
			}
			return true, nil
		}
	}
	return true, textfile.WriteAtomic(t.Path, next, t.Perm)
}
