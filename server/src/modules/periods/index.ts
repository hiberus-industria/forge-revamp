// API pública del módulo periods (D115): el estado abierto/cerrado de cada mes. Lo leen pricing,
// valuation, attribution y timesheets; cerrar y reabrir (P3.3) los orquesta valuation, que llama a
// `markClosed`/`markReopened` en la misma transacción que el snapshot (D193).
import type { Database, Transaction } from "../../shared/db/client.ts";
import type { Period } from "../../shared/kernel/index.ts";
import { postgresPeriodRepository } from "./adapters/out/postgres-period-repository.ts";
import { isClosedIn, type PeriodState } from "./domain/period-status.ts";

export type { PeriodState, PeriodStatus } from "./domain/period-status.ts";

/**
 * Bloqueo compartido de los meses en `tx` (D193): quien cambia un mes sin ser un uso nuevo
 * (revaloración, recálculo, confirmar un día) lo toma y no escribe en los que devuelve, cerrados.
 */
export type ClosedGuard = (tx: Transaction, periods: Iterable<Period>) => Promise<Set<Period>>;

export interface PeriodsModule {
  isClosed(period: Period): Promise<boolean>;
  /** Todos los meses cerrados (pocos: uno por mes desde el despliegue). */
  closedPeriods(): Promise<ReadonlySet<Period>>;
  /** Meses con fila, del más antiguo al más reciente. */
  states(): Promise<PeriodState[]>;
  readonly guard: ClosedGuard;
  lockForClose(tx: Transaction, period: Period): Promise<PeriodState | null>;
  markClosed(tx: Transaction, period: Period, version: number, by: string, at: Date): Promise<void>;
  markReopened(
    tx: Transaction,
    period: Period,
    by: string,
    reason: string,
    at: Date,
  ): Promise<void>;
}

export const createPeriodsModule = (deps: { db: Database }): PeriodsModule => {
  const repository = postgresPeriodRepository(deps.db);
  return {
    isClosed: async (period) => isClosedIn(await repository.closed(), period),
    closedPeriods: () => repository.closed(),
    states: () => repository.all(),
    guard: (tx, periods) => repository.lockShared(tx, periods),
    lockForClose: (tx, period) => repository.lockForClose(tx, period),
    markClosed: (tx, period, version, by, at) => repository.markClosed(tx, period, version, by, at),
    markReopened: (tx, period, by, reason, at) =>
      repository.markReopened(tx, period, by, reason, at),
  };
};
