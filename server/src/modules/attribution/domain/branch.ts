/**
 * Número de issue al principio de la rama, con un prefijo opcional (05 § algoritmo, A.3b):
 * `56-login` → 56, `feat/152-exportar-csv` → 152. No se aplica a `release/*` (`release/2026-12`
 * es una versión, no la issue 2026).
 */
const ISSUE_PREFIX = /^(?:[\w.-]+\/)?(\d+)[-_]/;

export const issueNumberFromBranch = (branch: string): number | null => {
  if (branch.startsWith("release/")) return null;
  const match = ISSUE_PREFIX.exec(branch);
  if (!match?.[1]) return null;
  const n = Number(match[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
