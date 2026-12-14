import type { AuditRecorder } from "../../../shared/audit/index.ts";
import { type AsyncResult, type Day, err, ok, type Period } from "../../../shared/kernel/index.ts";
import { assignTo, type Target } from "../domain/attribution.ts";
import { type EngineDeps, recomputeEvents } from "./engine.ts";
import type { PersonId, StoredAttribution, UsageEventId } from "./ports.ts";

export type AssignError =
  /** Algún uso no existe o no es de la persona. */
  | { readonly kind: "not_found" }
  /** Algún uso es de un mes cerrado (invariante 7). */
  | { readonly kind: "period_closed" }
  /** Algún uso es de un día confirmado: hay que reabrirlo antes (D70). */
  | { readonly kind: "day_confirmed" }
  /** La issue no existe o la tarea no admite imputación (cerrada, borrada, proyecto archivado). */
  | { readonly kind: "unknown_target" };

export type DayError = { readonly kind: "period_closed" };

export type ActiveContextError =
  | { readonly kind: "unknown_target" }
  /** El final del contexto no va después de ahora. */
  | { readonly kind: "invalid_window" };

export interface AttributionCommands {
  /**
   * Asignación manual desde «Horas» (05, D70, D98): a una tarea (conserva la issue) o a una issue
   * (su tarea la decide la issue). Recalcula esos usos en el acto.
   */
  assign(
    personId: PersonId,
    ids: readonly UsageEventId[],
    target: Target,
  ): AsyncResult<{ readonly assigned: number }, AssignError>;
  /** Congela la imputación de los usos del día (D70); antes imputa lo que aún no lo esté. */
  confirmDay(personId: PersonId, day: Day): AsyncResult<{ readonly frozen: number }, DayError>;
  /** Descongela el día y lo recalcula (con el mes abierto). */
  reopenDay(personId: PersonId, day: Day): AsyncResult<{ readonly recomputed: number }, DayError>;
  /** `forge use` (D5): el nuevo cierra el anterior. */
  setActiveContext(
    personId: PersonId,
    target: Target,
    options?: { readonly deviceId?: string; readonly until?: Date },
  ): AsyncResult<void, ActiveContextError>;
  clearActiveContext(personId: PersonId): Promise<void>;
  attributionsFor(ids: readonly UsageEventId[]): Promise<Map<UsageEventId, StoredAttribution>>;
}

const periodOfDay = (day: Day): Period => day.slice(0, 7) as Period;

export const attributionCommands = (
  deps: EngineDeps & { readonly audit: AuditRecorder },
): AttributionCommands => {
  const { repository, usage, catalog, periods, clock, audit } = deps;

  const targetExists = async (target: Target): Promise<boolean> =>
    target.kind === "work_item"
      ? (await catalog.workItemChargeCodes([target.id])).has(target.id)
      : (await catalog.usableChargeCodes([target.id])).has(target.id);

  return {
    async assign(personId, ids, target) {
      const wanted = [...new Set(ids)];
      const records = await usage.byIds(wanted);
      if (records.length !== wanted.length || records.some((r) => r.personId !== personId)) {
        return err({ kind: "not_found" });
      }
      const closed = await periods.closedPeriods();
      if (records.some((r) => closed.has(r.period))) return err({ kind: "period_closed" });
      const current = await repository.current(wanted);
      if (wanted.some((id) => current.get(id)?.frozenAt)) return err({ kind: "day_confirmed" });
      if (!(await targetExists(target))) return err({ kind: "unknown_target" });

      const manual = await repository.manualFor(wanted);
      const at = clock.now();
      await repository.setManual(
        wanted.map((id) => ({ id, assignment: assignTo(manual.get(id) ?? null, target) })),
        personId,
        at,
      );
      await audit.record({
        actorPersonId: personId,
        action: "attribution.assign",
        entityType: target.kind,
        entityId: target.id,
        payload: { usageEvents: wanted.length },
      });
      await recomputeEvents(deps, wanted);
      return ok({ assigned: wanted.length });
    },

    async confirmDay(personId, day) {
      if ((await periods.closedPeriods()).has(periodOfDay(day))) {
        return err({ kind: "period_closed" });
      }
      const ids = await usage.idsOnDay(personId, day);
      // Lo que el barrido aún no imputó se imputa ya, para congelarlo con su destino.
      await recomputeEvents(deps, ids);
      await repository.confirmDay(personId, day, ids, clock.now());
      await audit.record({
        actorPersonId: personId,
        action: "attribution.confirm_day",
        entityType: "day",
        entityId: day,
        payload: { usageEvents: ids.length },
      });
      return ok({ frozen: ids.length });
    },

    async reopenDay(personId, day) {
      if ((await periods.closedPeriods()).has(periodOfDay(day))) {
        return err({ kind: "period_closed" });
      }
      const ids = await usage.idsOnDay(personId, day);
      await repository.reopenDay(personId, day, ids);
      await audit.record({
        actorPersonId: personId,
        action: "attribution.reopen_day",
        entityType: "day",
        entityId: day,
        payload: { usageEvents: ids.length },
      });
      const r = await recomputeEvents(deps, ids);
      return ok({ recomputed: r.written });
    },

    async setActiveContext(personId, target, options = {}) {
      const at = clock.now();
      if (options.until && options.until <= at) return err({ kind: "invalid_window" });
      if (!(await targetExists(target))) return err({ kind: "unknown_target" });
      await repository.replaceActiveContext(
        personId,
        { deviceId: options.deviceId ?? null, target, until: options.until ?? null },
        at,
      );
      await audit.record({
        actorPersonId: personId,
        action: "attribution.set_active_context",
        entityType: target.kind,
        entityId: target.id,
        payload: options.until ? { until: options.until.toISOString() } : {},
      });
      return ok(undefined);
    },

    async clearActiveContext(personId) {
      await repository.replaceActiveContext(personId, null, clock.now());
    },

    attributionsFor: (ids) => repository.current(ids),
  };
};
