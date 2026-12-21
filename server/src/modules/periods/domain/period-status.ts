import type { Period } from "../../../shared/kernel/index.ts";

export type PeriodStatus = "open" | "closed";

/** Un mes sin fila está abierto (D115): solo se guardan los que se han cerrado alguna vez. */
export const isClosedIn = (closed: ReadonlySet<Period>, period: Period): boolean =>
  closed.has(period);

/** Estado guardado de un mes que se cerró alguna vez (07 § periods). */
export interface PeriodState {
  readonly period: Period;
  readonly status: PeriodStatus;
  /** Versión del último snapshot (0: nunca cerrado). */
  readonly snapshotVersion: number;
  readonly closedAt: Date | null;
  readonly closedBy: string | null;
  readonly reopenedAt: Date | null;
  readonly reopenedBy: string | null;
  readonly reopenReason: string | null;
}

/** Clave del bloqueo advisory de un mes (D193): exclusivo al cerrar, compartido al escribir en él. */
export const periodLockKey = (period: Period): string => `period|${period}`;
