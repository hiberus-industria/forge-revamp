// Package tools es la lista de herramientas que configura Forge.
package tools

import (
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/claudecode"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/codex"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/copilot"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/opencode"
	"github.com/hiberus-industria/forge/cli/internal/harnesscfg/vscode"
)

// All son todas. run ejecuta opencode, que es quien cambia su configuración.
func All(run opencode.Run) []harnesscfg.Tool {
	return []harnesscfg.Tool{claudecode.Tool{}, copilot.Tool{}, vscode.Tool{}, opencode.Tool{Run: run}, codex.Tool{}}
}
