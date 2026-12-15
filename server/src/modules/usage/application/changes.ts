import type { Day, Id, Period } from "../../../shared/kernel/index.ts";
import type { DeviceId, PersonId } from "../domain/usage-event.ts";

/**
 * Posición en la lista de cambios de los consumos (D143): el id de la transacción que guardó el
 * consumo o sustituyó sus medidas (`xid8`, como texto) y, para desempatar, el id del consumo.
 */
export interface ChangeCursor {
  readonly xid: string;
  readonly id: Id<"UsageEvent">;
}

/** Lo que otro módulo necesita de un consumo para valorarlo o imputarlo: lo observado, sin más. */
export interface UsageRecord {
  readonly id: Id<"UsageEvent">;
  readonly personId: PersonId;
  readonly deviceId: DeviceId;
  readonly toolKind: string;
  readonly providerRaw: string;
  readonly modelRaw: string;
  readonly occurredAt: Date;
  readonly period: Period;
  readonly tokens: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite5m: number;
    readonly cacheWrite1h: number;
    readonly reasoning: number;
  };
  /** Decimales con punto, sin redondear (lo que reporta el harness). */
  readonly reportedCostUsd: string | null;
  readonly reportedCredits: string | null;
  readonly speed: "standard" | "fast";
  /** Repositorio canónico (`github.com/org/repo`) y rama del momento; nulos fuera de un repo. */
  readonly ctxRepo: string | null;
  readonly ctxBranch: string | null;
  /** Carpeta de trabajo relativa al home: agrupa lo «Sin tarea» fuera de un repo (05). */
  readonly ctxPath: string | null;
}

/** Un consumo hecho en un repositorio, con su rama (recálculo por rama, 05). */
export interface UsageOnBranch {
  readonly id: Id<"UsageEvent">;
  readonly branch: string | null;
}

export interface ChangedUsage {
  readonly items: readonly UsageRecord[];
  /** Dónde seguir; el mismo que se pidió si no hay nada nuevo. */
  readonly next: ChangeCursor | null;
}

export interface UsageReads {
  /**
   * Consumos nuevos o con medidas sustituidas después de `after` (null: desde el principio), en
   * orden de transacción. Solo devuelve los de transacciones ya terminadas (por debajo del `xmin`
   * de la instantánea de Postgres): una ingesta a medio confirmar aparece en una llamada posterior,
   * nunca detrás del cursor. Así quien avanza el cursor no pierde ninguno (D143).
   */
  changedAfter(after: ChangeCursor | null, limit: number): Promise<ChangedUsage>;
  byIds(ids: readonly Id<"UsageEvent">[]): Promise<UsageRecord[]>;
  /** Consumos de un mes, por id, a partir de `afterId` (exclusivo). */
  inPeriod(period: Period, afterId: Id<"UsageEvent"> | null, limit: number): Promise<UsageRecord[]>;
  /**
   * Consumos hechos en alguno de estos repositorios (nombres tal como los guarda el contexto) y,
   * si se pasan, en alguna de estas ramas.
   */
  onBranches(
    repos: readonly string[],
    branches: readonly string[] | null,
  ): Promise<UsageOnBranch[]>;
  /** Consumos de una persona en un día de Madrid. */
  idsOnDay(personId: PersonId, day: Day): Promise<Id<"UsageEvent">[]>;
  /** Consumos de una persona en `[from, to)`, por instante. */
  between(personId: PersonId, from: Date, to: Date): Promise<UsageRecord[]>;
  /** Días de Madrid entre `from` y `to` (incluidos) con algún consumo de la persona, y cuántos. */
  activeDays(
    personId: PersonId,
    from: Day,
    to: Day,
  ): Promise<{ readonly day: Day; readonly uses: number }[]>;
}
