// Configuración de Salud (D105, D171): retención de cada harness, herramientas que no se pueden
// releer y cada cuánto debe terminar bien cada job periódico.
import { RESOLVE_JOB } from "../modules/attribution/index.ts";
import { SYNC_CODE_HOST_JOB, SYNC_TRACKER_JOB } from "../modules/catalog/index.ts";
import { SNAPSHOT_JOB } from "../modules/pricing/index.ts";
import { PR_COMMENT_JOB, REFRESH_JOB, type SweepRule } from "../modules/reporting/index.ts";
import { EXPORT_PENDING_JOB } from "../modules/timesheets/index.ts";
import { VALUE_JOB } from "../modules/valuation/index.ts";

/**
 * Días que un harness guarda lo que Forge no ha leído (04 § Cambios de formato): Claude Code borra
 * a los ~30 días (`cleanupPeriodDays`); Copilot CLI, opencode y el fichero de VS Code no podan.
 */
const RETENTION_DAYS: Readonly<Record<string, number>> = { claude_code: 30 };

export const harnesses = {
  retentionDays: (toolKind: string): number | null => RETENTION_DAYS[toolKind] ?? null,
  // VS Code trunca su fichero tras leerlo: no hay nada que releer (D104).
  notRereadable: new Set(["copilot_vscode"]),
  known: ["claude_code", "codex", "copilot_cli", "copilot_vscode", "opencode"],
} as const;

/** Dos periodos de cada job (D171); los barridos de usos, 15 min (D105). */
export const SWEEP_RULES: readonly SweepRule[] = [
  { job: VALUE_JOB, lateAfterMinutes: 15, required: true },
  { job: RESOLVE_JOB, lateAfterMinutes: 15, required: true },
  { job: SNAPSHOT_JOB, lateAfterMinutes: 26 * 60, required: true },
  { job: SYNC_CODE_HOST_JOB, lateAfterMinutes: 30, required: false },
  { job: PR_COMMENT_JOB, lateAfterMinutes: 30, required: false },
  // Solo anota una pasada cuando algo cambió: sin ingesta, el atraso no es un problema.
  { job: REFRESH_JOB, lateAfterMinutes: 24 * 60, required: false },
  { job: SYNC_TRACKER_JOB, lateAfterMinutes: 2 * 60, required: false },
  { job: EXPORT_PENDING_JOB, lateAfterMinutes: 2 * 60, required: false },
];
