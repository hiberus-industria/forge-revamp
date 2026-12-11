import type { ChannelMapping } from "../domain/channel.ts";
import type {
  DeviceId,
  IncomingUsage,
  MeasuresReplacement,
  PersonId,
  StoredUsage,
} from "../domain/usage-event.ts";

/** Dueño de los dispositivos (identity): qué dispositivos son de la persona y siguen vivos. */
export interface DeviceOwnership {
  activeIdsOf(personId: PersonId, ids: readonly DeviceId[]): Promise<ReadonlySet<DeviceId>>;
}

export interface UsageWrite {
  readonly personId: PersonId;
  readonly ingestedAt: Date;
  readonly inserts: readonly IncomingUsage[];
  readonly replacements: readonly MeasuresReplacement[];
}

export interface UsageRepository {
  findByEventIds(eventIds: readonly string[]): Promise<Map<string, StoredUsage>>;
  /**
   * Guarda el lote en una transacción: sesiones, consumos nuevos y sustituciones de medidas.
   * Devuelve los `eventId` nuevos que otra petición insertó a la vez (no se guardan dos veces).
   */
  save(write: UsageWrite): Promise<{ raced: ReadonlySet<string> }>;
  /** Instante del consumo más antiguo; `null` si aún no hay ninguno. */
  oldestOccurredAt(): Promise<Date | null>;
}

export interface ChannelRepository {
  all(): Promise<ChannelMapping[]>;
}
