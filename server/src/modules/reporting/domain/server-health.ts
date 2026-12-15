// Hoja «Servidor» de Salud (D105, D171): cuándo un job periódico está atrasado. Reglas puras.

const MINUTE_MS = 60_000;

/** Última pasada de un job periódico (`sweep_runs`). */
export interface SweepRun {
  readonly job: string;
  readonly lastStartedAt: Date;
  readonly lastFinishedAt: Date | null;
  readonly lastSucceededAt: Date | null;
  readonly processed: number;
  readonly error: string | null;
}

/** Cada cuánto debe terminar bien un job (D171): dos periodos. */
export interface SweepRule {
  readonly job: string;
  readonly lateAfterMinutes: number;
  /** Debe correr siempre: sin ninguna pasada, sale atrasado. Los demás solo si han corrido. */
  readonly required: boolean;
}

/** Usos sin valorar o sin imputar y sin motivo conocido durante más de 1 h (D105). */
export const UNKNOWN_PENDING_AFTER_MINUTES = 60;

/**
 * Atrasado: sin terminar bien en su plazo o, en los barridos de usos (valoración, imputación), con
 * usos pendientes sin motivo conocido (`unknownPending`, D105).
 */
export const isLate = (
  rule: SweepRule,
  run: SweepRun | null,
  now: Date,
  unknownPending: number,
): boolean => {
  if (unknownPending > 0) return true;
  const ok = run?.lastSucceededAt;
  if (!ok) return true;
  return now.getTime() - ok.getTime() > rule.lateAfterMinutes * MINUTE_MS;
};

/** Desde el 1 de noviembre se avisa si falta el calendario laboral del año siguiente (D108). */
export const missingCalendarYear = (
  today: string,
  covers: (year: number) => boolean,
): number | null => {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  if (month < 11) return null;
  return covers(year + 1) ? null : year + 1;
};
