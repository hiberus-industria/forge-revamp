package translate

import "github.com/hiberus-industria/forge/cli/internal/journal"

// githubCopilot es el proveedor de lo que paga GitHub Copilot.
const githubCopilot = "github-copilot"

// vscodePayer es quien paga una llamada de Claude o de Codex hecha dentro de VS Code
// (04-acl.md § Quién paga en VS Code); false, si no es de ahí. Sale del código de VS Code
// 1.151.1: a Codex le pone siempre su intermediario de Copilot; a Claude, también, salvo
// con un modelo del grupo Anthropic, que va directo con la cuenta de la persona. En ese caso
// Claude hereda el entorno de VS Code: con un intermediario propio ahí, el atributo también
// es true y se carga a Copilot. Nada en la señal lo distingue.
func vscodePayer(l journal.Line) (provider string, ok bool) {
	if text(l.Res, "service.namespace") != vscodeNamespace {
		return "", false
	}
	if l.Attrs["anthropic.custom_base_url"] == false {
		return anthropic, true
	}
	return githubCopilot, true
}
