import type { Transaction } from "../../../shared/db/client.ts";
import type { Period } from "../../../shared/kernel/index.ts";
import type { PeriodState } from "../domain/period-status.ts";

export interface PeriodRepository {
  /** Meses con estado `closed`. */
  closed(): Promise<Set<Period>>;
  /** Todos los meses con fila (cerrados alguna vez), del más antiguo al más reciente. */
  all(): Promise<PeriodState[]>;
  /** Bloqueo exclusivo del mes en `tx` y su estado dentro de ella (D193). */
  lockForClose(tx: Transaction, period: Period): Promise<PeriodState | null>;
  /** Bloqueo compartido de cada mes en `tx`; devuelve los que están cerrados (D193). */
  lockShared(tx: Transaction, periods: Iterable<Period>): Promise<Set<Period>>;
  /** Marca el mes cerrado con una versión nueva (upsert, D192). */
  markClosed(
    tx: Transaction,
    period: Period,
    snapshotVersion: number,
    by: string,
    at: Date,
  ): Promise<void>;
  markReopened(
    tx: Transaction,
    period: Period,
    by: string,
    reason: string,
    at: Date,
  ): Promise<void>;
}
