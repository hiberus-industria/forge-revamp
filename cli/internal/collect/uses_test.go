package collect

import (
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
)

// Los recolectores solo leen hasta que el equipo pasa a la telemetría (internal/activation).
// Estos son los únicos ficheros de producto que los nombran, con el paquete de trabajo que
// quita cada uno (phases/phase-4.md § Código que se borra): ninguno más, o contarían dos
// veces y no se podrían borrar.
var uses = map[string]string{
	"cli/collectors.go":  "P4.6b",
	"cli/daemon.go":      "P4.6b",
	"daemon/daemon.go":   "P4.6b",
	"cli/collectcmds.go": "P4.6b", // forge debug
	"cli/hint.go":        "P4.6b", // la ventana de contexto
	"config/config.go":   "P4.6b", // [collectors]
	"cli/status.go":      "P4.3c",
	"doctor/doctor.go":   "P4.3c",
	"hint/hint.go":       "P4.3c",
}

func TestOnlyTheTransitionUsesTheCollectors(t *testing.T) {
	found := map[string]bool{}
	err := filepath.WalkDir("..", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && d.Name() == "collect" {
			return filepath.SkipDir
		}
		if d.IsDir() || !strings.HasSuffix(p, ".go") || strings.HasSuffix(p, "_test.go") {
			return nil
		}
		f, err := parser.ParseFile(token.NewFileSet(), p, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		for _, i := range f.Imports {
			if strings.Contains(i.Path.Value, "/cli/internal/collect") {
				name := strings.TrimPrefix(filepath.ToSlash(p), "../")
				if found[name] = true; uses[name] == "" {
					t.Errorf("%s uses the collectors", name)
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for name := range uses {
		if !found[name] {
			t.Errorf("%s does not use the collectors: take it out of the list", name)
		}
	}
}
