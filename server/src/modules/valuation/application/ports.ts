import type { Id, Period } from "../../../shared/kernel/index.ts";
import type { AliasUses } from "../../pricing/index.ts";
import type { ChangeCursor } from "../../usage/index.ts";
import type { Pending, PendingReason, Valuation } from "../domain/valuation.ts";

export type UsageEventId = Id<"UsageEvent">;

export interface ValuationWrite {
  /** Valoraciones nuevas o que cambian (las iguales no se pasan: repetir no escribe nada). */
  readonly valued: readonly { readonly id: UsageEventId; readonly valuation: Valuation }[];
  /** Usos que no se pueden valorar; si tenían valoración, se quita (ya no es vigente). */
  readonly pending: readonly { readonly id: UsageEventId; readonly pending: Pending }[];
  /** Usos que se han vuelto a intentar sin cambios de motivo (solo se anota el intento). */
  readonly retried: readonly UsageEventId[];
  /** Nuevo cursor de la lista de cambios, en la misma transacción (D143). */
  readonly cursor?: ChangeCursor;
  /**
   * Revaloración de este mes: solo se escribe si sigue abierto, con su bloqueo compartido tomado
   * en la transacción (D193).
   */
  readonly openPeriod?: Period;
}

export interface ValuationRepository {
  cursor(): Promise<ChangeCursor | null>;
  /** Valoraciones vigentes y motivos pendientes de estos usos. */
  current(ids: readonly UsageEventId[]): Promise<{
    valuations: Map<UsageEventId, Valuation>;
    pending: Map<UsageEventId, Pending>;
  }>;
  /** Guarda el lote en una transacción; `false` si no escribió porque `openPeriod` está cerrado. */
  apply(write: ValuationWrite, at: Date): Promise<boolean>;
  /** Usos pendientes por id, a partir de `afterId` (exclusivo). */
  pendingIds(afterId: UsageEventId | null, limit: number): Promise<UsageEventId[]>;
  pendingByReason(): Promise<Map<PendingReason, number>>;
  pendingByAlias(): Promise<Map<string, number>>;
  /** La suscripción con más usos de un alias, valorados o no. */
  mainSubscription: AliasUses["mainSubscription"];
}
