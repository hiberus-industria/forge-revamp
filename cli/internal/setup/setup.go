// Package setup son los pasos de forge setup (08 § Comandos) que no son de otro paquete:
// qué herramientas hay, la clave de Redmine y cómo activar systemd en WSL. La activación es
// de internal/activation; el orden y la presentación los pone internal/tui.
package setup

import (
	"strings"

	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
)

// Harness es una herramienta instalada, tal como la ve setup.
type Harness struct {
	Kind, Name string
	// Files es lo que Forge puede cambiar para configurarla.
	Files []string
}

// Detect son las herramientas instaladas en un equipo.
func Detect(tools []harnesscfg.Tool, e harnesscfg.Env) []Harness {
	var out []Harness
	for _, t := range tools {
		if d := t.Detect(e); d.Installed {
			out = append(out, Harness{Kind: t.Kind(), Name: harnesscfg.DisplayName(t.Kind()), Files: d.Paths})
		}
	}
	return out
}

// Targets es lo que se configuraría, una línea por herramienta.
func Targets(hs []Harness) []string {
	out := make([]string, len(hs))
	for i, h := range hs {
		out[i] = h.Name + ": " + strings.Join(h.Files, ", ")
	}
	return out
}
