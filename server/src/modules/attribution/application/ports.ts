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
    /** El día ya está confirmado: la imputación nace congelada (D70). */
    readonly frozen: boolean;
  }[];
  /** Nuevo cursor de la lista de cambios, en la misma transacción (D143). */
  readonly cursor?: ChangeCursor;
}

export interface AttributionRepository {
  cursor(): Promise<ChangeCursor | null>;
  current(ids: readonly UsageEventId[]): Promise<Map<UsageEventId, StoredAttribution>>;
  /** Guarda el lote en una transacción; `version` sube en cada cambio. */
  apply(write: AttributionWrite, at: Date): Promise<void>;
  manualFor(ids: readonly UsageEventId[]): Promise<Map<UsageEventId, ManualAssignment>>;
  setManual(
    assignments: readonly { readonly id: UsageEventId; readonly assignment: ManualAssignment }[],
    by: PersonId,
    at: Date,
  ): Promise<void>;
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
  /** De estos pares persona-día, los confirmados (clave `persona|día`). */
  confirmedDays(pairs: readonly { personId: PersonId; day: Day }[]): Promise<Set<string>>;
  /** Registra el día y congela las imputaciones de estos usos (D70). */
  confirmDay(personId: PersonId, day: Day, ids: readonly UsageEventId[], at: Date): Promise<void>;
  /** Quita el día confirmado y descongela estos usos. */
  reopenDay(personId: PersonId, day: Day, ids: readonly UsageEventId[]): Promise<void>;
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
