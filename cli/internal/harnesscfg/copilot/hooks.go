package copilot

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/jsonc"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/textfile"
	"github.com/hiberus-industria/forge/cli/internal/hook"
)

// HookFile es el fichero de los avisos. Es entero de Forge.
func HookFile(e harnesscfg.Env) string {
	return filepath.Join(e.Dir("COPILOT_HOME", ".copilot"), "hooks", "forge.json")
}

func hookContent(e harnesscfg.Env) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(hook.Copilot(e.ForgeCommand())); err != nil {
		return nil, fmt.Errorf("encode Copilot hooks: %w", err)
	}
	return buf.Bytes(), nil
}

// hookSet es lo que hace falta de un fichero de avisos para reconocer el de Forge.
type hookSet struct {
	Hooks map[string][]struct {
		Bash string `json:"bash"`
	} `json:"hooks"`
}

var ownHook = regexp.MustCompile(`(?:^'|[/\\])forge(?:\.exe)?' hook \w+$`)

// ownHooks dice si un fichero de avisos es el de Forge, de esta versión o de otra.
func ownHooks(data []byte) bool {
	var set hookSet
	if json.Unmarshal(data, &set) != nil || len(set.Hooks) == 0 {
		return false
	}
	for _, entries := range set.Hooks {
		for _, h := range entries {
			if !ownHook.MatchString(h.Bash) {
				return false
			}
		}
	}
	return true
}

// HooksApplied dice si los avisos de carpeta están puestos.
func HooksApplied(e harnesscfg.Env) (bool, error) {
	want, err := hookContent(e)
	if err != nil {
		return false, err
	}
	f, err := textfile.Load(HookFile(e), 0o600)
	return err == nil && bytes.Equal(f.Data, want), err
}

// ApplyHooks pone los avisos de carpeta.
func ApplyHooks(e harnesscfg.Env) (harnesscfg.Change, error) {
	if err := e.Valid(); err != nil {
		return harnesscfg.Change{}, err
	}
	want, err := hookContent(e)
	if err != nil {
		return harnesscfg.Change{}, err
	}
	p := HookFile(e)
	changed, err := textfile.Edit(p, 0o600, jsonc.Format, func(data, _ []byte) (next, clean []byte, err error) {
		if len(data) > 0 && !ownHooks(data) {
			return nil, nil, &harnesscfg.ManualError{Path: p, Fix: "Cambia de nombre " + p + ", que no es de Forge,", Write: string(want), Err: errors.New("not Forge's hook file")}
		}
		return want, nil, nil
	})
	return changedFile(p, changed), err
}

// RemoveHooks quita los avisos de carpeta, y la carpeta de los avisos si queda vacía.
func RemoveHooks(e harnesscfg.Env) (harnesscfg.Change, error) {
	if err := e.Valid(); err != nil {
		return harnesscfg.Change{}, err
	}
	p := HookFile(e)
	data, err := os.ReadFile(p)
	if errors.Is(err, fs.ErrNotExist) || err == nil && !ownHooks(data) {
		return harnesscfg.Change{}, nil
	}
	if err != nil {
		return harnesscfg.Change{}, fmt.Errorf("read Copilot hooks: %w", err)
	}
	if err := os.Remove(p); err != nil {
		return harnesscfg.Change{}, fmt.Errorf("remove Copilot hooks: %w", err)
	}
	_ = os.Remove(filepath.Dir(p))
	return changedFile(p, true), nil
}

func changedFile(p string, changed bool) harnesscfg.Change {
	if !changed {
		return harnesscfg.Change{}
	}
	return harnesscfg.Change{Files: []string{p}}
}
