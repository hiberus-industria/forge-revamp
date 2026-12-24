// Textos del comentario de coste de la PR (05 § Coste por PR): nombres visibles de cada herramienta
// y la línea de la tarea del gestor.
import type { PrCommentLabelsConfig } from "../modules/reporting/index.ts";

const TOOLS: Readonly<Record<string, string>> = {
  claude_code: "Claude Code",
  copilot_cli: "Copilot CLI",
  copilot_vscode: "Copilot en VS Code",
  opencode: "opencode",
  codex: "Codex",
};

export const prCommentLabels: PrCommentLabelsConfig = {
  tool: (kind) => TOOLS[kind] ?? kind,
  chargeCode: (c) => (c.ref ? `Redmine #${c.ref} ${c.name}` : `Redmine ${c.name}`),
};
