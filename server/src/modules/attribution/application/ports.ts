import type { Transaction } from "../../../shared/db/client.ts";
import type { Day, Id } from "../../../shared/kernel/index.ts";
import type { ChangeCursor } from "../../usage/index.ts";
import type {
  ActiveContext,
  ChargeCodeId,
  ManualAssignment,
  Resolution,
  Target,
  WorkItemId,
} from "../domain/attribution.ts";

export type UsageEventId = Id<"UsageEvent">;
export type PersonId = Id<"Person">;

/** Imputación guardada: el resultado y si está congelada (D70). */
export interface StoredAttribution {
  readonly resolution: Resolution;
  readonly frozenAt: Date | null;
  readonly version: number;
}

export interface AttributionWrite {
  /** Imputaciones nuevas o que cambian (las iguales no se pasan: repetir no escribe nada). */
  readonly resolved: readonly {
    readonly id: UsageEventId;
    readonly resolution: Resolution;
    /** Persona y día del uso: si el día está confirmado, la imputación nace congelada (D70). */
    readonly personId: PersonId;
    readonly day: Day;
  }[];
  /** Nuevo cursor de la lista de cambios, en la misma transacción (D143). */
  readonly cursor?: ChangeCursor;
  /**
   * Recálculo (no son usos nuevos): no se escribe en los meses cerrados, mirados con su bloqueo
   * compartido dentro de la transacción (D193).
   */
  readonly openOnly?: boolean;
}

export interface AttributionRepository {
  cursor(): Promise<ChangeCursor | null>;
  current(ids: readonly UsageEventId[]): Promise<Map<UsageEventId, StoredAttribution>>;
  /**
   * Guarda el lote en una transacción; `version` sube en cada cambio. Toma el bloqueo compartido de
   * cada persona-día del lote y mira ahí dentro si el día está confirmado, así un uso no se escapa
   * sin congelar mientras se confirma su día (F010).
   */
  apply(write: AttributionWrite, at: Date): Promise<void>;
  manualFor(ids: readonly UsageEventId[]): Promise<Map<UsageEventId, ManualAssignment>>;
  setManual(
    assignments: readonly { readonly id: UsageEventId; readonly assignment: ManualAssignment }[],
    by: PersonId,
    at: Date,
  ): Promise<void>;
  /** Borra las asignaciones manuales de estos usos (deshacer, F072) y dice cuáles la tenían. */
  deleteManual(ids: readonly UsageEventId[]): Promise<UsageEventId[]>;
  /** Contextos de estas personas que se solapan con `[from, to]`. */
  activeContexts(
    personIds: readonly PersonId[],
    from: Date,
    to: Date,
  ): Promise<Map<PersonId, ActiveContext[]>>;
  /** Cierra el contexto abierto de la persona (en `at`) y, si se pasa, abre otro. */
  replaceActiveContext(
    personId: PersonId,
    next: {
      readonly deviceId: string | null;
      readonly target: Target;
      readonly until: Date | null;
    } | null,
    at: Date,
  ): Promise<void>;
  /**
   * Ejecuta `fn` en una transacción con el bloqueo exclusivo del día: mientras tanto ningún lote de
   * imputación de ese día se guarda (esperan a que termine, F010). Toma también el bloqueo
   * compartido del mes y dice si está cerrado (D193).
   */
  withDayLock<T>(
    personId: PersonId,
    day: Day,
    fn: (tx: Transaction, state: { readonly periodClosed: boolean }) => Promise<T>,
  ): Promise<T>;
  /** Registra el día y congela las imputaciones de estos usos (D70). Dentro de `withDayLock`. */
  confirmDay(
    tx: Transaction,
    personId: PersonId,
    day: Day,
    ids: readonly UsageEventId[],
    at: Date,
  ): Promise<void>;
  /** Quita el día confirmado y descongela estos usos. Dentro de `withDayLock`. */
  reopenDay(
    tx: Transaction,
    personId: PersonId,
    day: Day,
    ids: readonly UsageEventId[],
  ): Promise<void>;
  /** Sin resolver y sin congelar, por id a partir de `afterId` (exclusivo). */
  unresolvedIds(afterId: UsageEventId | null, limit: number): Promise<UsageEventId[]>;
  /** Sin congelar, cuya imputación apunta a estas issues o estas partidas. */
  idsReferencing(refs: {
    readonly workItemIds: readonly WorkItemId[];
    readonly chargeCodeIds: readonly ChargeCodeId[];
  }): Promise<UsageEventId[]>;
  counts(): Promise<{ resolved: number; unresolved: number }>;
}

/** `persona|día`: clave de los días confirmados. */
export const dayKey = (personId: string, day: Day): string => `${personId}|${day}`;

/** Clave del bloqueo advisory del día de una persona en la imputación (F010). */
export const dayLockKey = (personId: string, day: Day): string =>
  `attribution-day|${personId}|${day}`;
