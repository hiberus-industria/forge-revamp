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

// restarts es qué hacer con una herramienta para que lea su configuración nueva. La orden de
// Codex reinicia el proceso de fondo que sigue en marcha al cerrarlo; Forge no la ejecuta,
// porque cortaría una respuesta (12-telemetry.md § El puerto no se cierra nunca).
var restarts = map[string][2]string{
	"claude_code":    {"Cierra Claude Code y vuelve a abrirlo."},
	"copilot_cli":    {"Cierra la aplicación del terminal (también VS Code), no solo la pestaña, y vuelve a abrirla."},
	"copilot_vscode": {"Cierra VS Code y vuelve a abrirlo."},
	"codex":          {"Cierra Codex, ejecuta esta orden y vuelve a abrirlo:", "codex app-server daemon restart"},
}

// RestartHelp dice qué hacer para que Forge cuente una herramienta recién configurada (es-ES)
// y, si hace falta, con qué orden. Vacío si no hay que hacer nada (opencode).
func RestartHelp(kind string) (help, command string) {
	r := restarts[kind]
	return r[0], r[1]
}
