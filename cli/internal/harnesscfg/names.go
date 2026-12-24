package harnesscfg

// displayNames son los nombres de los harnesses que ve la persona.
var displayNames = map[string]string{
	"claude_code":    "Claude Code",
	"opencode":       "opencode",
	"copilot_cli":    "Copilot CLI",
	"copilot_vscode": "Copilot en VS Code",
	"codex":          "Codex",
}

// DisplayName es el nombre de un tool.kind para la persona.
func DisplayName(kind string) string {
	if n, ok := displayNames[kind]; ok {
		return n
	}
	return kind
}
