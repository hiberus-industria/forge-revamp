import type { AuditRecorder } from "../../../shared/audit/index.ts";
import type { Transaction } from "../../../shared/db/client.ts";
import {
  type AsyncResult,
  addDays,
  type Day,
  dayOf,
  err,
  ok,
  type Period,
  startOfDay,
} from "../../../shared/kernel/index.ts";
import { assignTo, type Resolution, type Target } from "../domain/attribution.ts";
import { type EngineDeps, type ResolveNowQuery, recomputeEvents, resolveNow } from "./engine.ts";
import { attributionFingerprint } from "./fingerprint.ts";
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

export type ConfirmError =
  | DayError
  /** La imputación del día cambió desde que la persona la vio (huella distinta, F034). */
  | { readonly kind: "stale" }
  /** Quedan usos «Sin tarea» (o aún sin imputar): no se puede confirmar (05). */
  | { readonly kind: "unresolved"; readonly count: number };

/**
 * Lo que se hace en la misma transacción que confirma o reabre (el estado del día en «Horas»), con
 * el instante con el que se congelan los usos.
 */
export type WithinDay = (tx: Transaction, at: Date) => Promise<void>;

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
  /** Quita la asignación manual de estos usos y los recalcula (F072): vuelven a la rama o a «Sin tarea». */
  unassign(
    personId: PersonId,
    ids: readonly UsageEventId[],
  ): AsyncResult<{ readonly unassigned: number }, Exclude<AssignError, { kind: "unknown_target" }>>;
  /**
   * Congela la imputación de los usos del día (D70); antes imputa lo que aún no lo esté. Con el día
   * bloqueado: si se pasa `expected`, la huella del día debe coincidir (F034); no puede quedar nada
   * sin resolver; `within` se ejecuta en la misma transacción.
   */
  confirmDay(
    personId: PersonId,
    day: Day,
    options?: { readonly expected?: string; readonly within?: WithinDay },
  ): AsyncResult<{ readonly frozen: number }, ConfirmError>;
  /** Descongela el día y lo recalcula (con el mes abierto); `within`, en la misma transacción. */
  reopenDay(
    personId: PersonId,
    day: Day,
    options?: { readonly within?: WithinDay },
  ): AsyncResult<{ readonly recomputed: number }, DayError>;
  /**
   * `forge use` (D5): el nuevo cierra el anterior. Sin `until`, dura hasta el final del día en
   * Madrid (F070): un contexto olvidado no se arrastra a otros días.
   */
  setActiveContext(
    personId: PersonId,
    target: Target,
    options?: { readonly deviceId?: string; readonly until?: Date },
  ): AsyncResult<{ readonly until: Date }, ActiveContextError>;
  clearActiveContext(personId: PersonId): Promise<void>;
  /** Dónde se imputaría ahora un uso en ese repo y rama (statusline, `GET /me/context`). */
  resolveNow(personId: PersonId, query: ResolveNowQuery): Promise<Resolution>;
  attributionsFor(ids: readonly UsageEventId[]): Promise<Map<UsageEventId, StoredAttribution>>;
}

const periodOfDay = (day: Day): Period => day.slice(0, 7) as Period;

/**
 * Los usos y su destino antes de la orden (D124): `manual_assignments` guarda solo el último. Un uso
 * que aún no se había imputado sale sin destino.
 */
const auditedUses = (
  ids: readonly UsageEventId[],
  before: ReadonlyMap<UsageEventId, StoredAttribution>,
) => ({
  usageEvents: ids.length,
  previous: ids.map((id) => {
    const resolution = before.get(id)?.resolution;
    return {
      usageEventId: id,
      chargeCodeId: resolution?.chargeCodeId ?? null,
      source: resolution?.source ?? null,
      workItemId: resolution?.workItemId ?? null,
      workItemSource: resolution?.workItemSource ?? null,
    };
  }),
});

export const attributionCommands = (
  deps: EngineDeps & { readonly audit: AuditRecorder },
): AttributionCommands => {
  const { repository, usage, catalog, periods, clock, audit } = deps;

  const targetExists = async (target: Target): Promise<boolean> =>
    target.kind === "work_item"
      ? (await catalog.workItemChargeCodes([target.id])).has(target.id)
      : (await catalog.usableChargeCodes([target.id])).has(target.id);

  /** Los usos son de la persona, de meses abiertos y de días sin confirmar; da su imputación actual. */
  const editable = async (
    personId: PersonId,
    wanted: readonly UsageEventId[],
  ): AsyncResult<
    Map<UsageEventId, StoredAttribution>,
    Exclude<AssignError, { kind: "unknown_target" }>
  > => {
    const records = await usage.byIds(wanted);
    if (records.length !== wanted.length || records.some((r) => r.personId !== personId)) {
      return err({ kind: "not_found" });
    }
    const closed = await periods.closedPeriods();
    if (records.some((r) => closed.has(r.period))) return err({ kind: "period_closed" });
    const current = await repository.current(wanted);
    if (wanted.some((id) => current.get(id)?.frozenAt)) return err({ kind: "day_confirmed" });
    return ok(current);
  };

  return {
    async assign(personId, ids, target) {
      const wanted = [...new Set(ids)];
      const allowed = await editable(personId, wanted);
      if (!allowed.ok) return allowed;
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
        payload: auditedUses(wanted, allowed.value),
      });
      await recomputeEvents(deps, wanted);
      return ok({ assigned: wanted.length });
    },

    async unassign(personId, ids) {
      const wanted = [...new Set(ids)];
      const allowed = await editable(personId, wanted);
      if (!allowed.ok) return allowed;
      const removed = await repository.deleteManual(wanted);
      if (removed.length > 0) {
        await audit.record({
          actorPersonId: personId,
          action: "attribution.unassign",
          entityType: "usage_events",
          entityId: personId,
          payload: auditedUses(removed, allowed.value),
        });
        await recomputeEvents(deps, wanted);
      }
      return ok({ unassigned: removed.length });
    },

    async confirmDay(personId, day, options = {}) {
      if ((await periods.closedPeriods()).has(periodOfDay(day))) {
        return err({ kind: "period_closed" });
      }
      // Lo que el barrido aún no imputó se imputa ya, para congelarlo con su destino.
      await recomputeEvents(deps, await usage.idsOnDay(personId, day));
      const result = await repository.withDayLock(
        personId,
        day,
        async (tx, { periodClosed }): AsyncResult<number, ConfirmError> => {
          // Con el día bloqueado ningún lote de imputación de este día se guarda: lo leído es lo
          // que se congela (F010). El mes, con su bloqueo compartido: si se cerró, no (D193).
          if (periodClosed) return err({ kind: "period_closed" });
          const ids = await usage.idsOnDay(personId, day);
          const current = await repository.current(ids);
          if (
            options.expected !== undefined &&
            attributionFingerprint(ids, current) !== options.expected
          ) {
            return err({ kind: "stale" });
          }
          const unresolved = ids.filter(
            (id) => current.get(id)?.resolution.status !== "resolved",
          ).length;
          if (unresolved > 0) return err({ kind: "unresolved", count: unresolved });
          const at = clock.now();
          await repository.confirmDay(tx, personId, day, ids, at);
          await options.within?.(tx, at);
          return ok(ids.length);
        },
      );
      if (!result.ok) return result;
      await audit.record({
        actorPersonId: personId,
        action: "attribution.confirm_day",
        entityType: "day",
        entityId: day,
        payload: { usageEvents: result.value },
      });
      return ok({ frozen: result.value });
    },

    async reopenDay(personId, day, options = {}) {
      if ((await periods.closedPeriods()).has(periodOfDay(day))) {
        return err({ kind: "period_closed" });
      }
      const ids = await repository.withDayLock(personId, day, async (tx, { periodClosed }) => {
        if (periodClosed) return null;
        const ids = await usage.idsOnDay(personId, day);
        await repository.reopenDay(tx, personId, day, ids);
        await options.within?.(tx, clock.now());
        return ids;
      });
      if (!ids) return err({ kind: "period_closed" });
      await audit.record({
        actorPersonId: personId,
        action: "attribution.reopen_day",
        entityType: "day",
        entityId: day,
        payload: { usageEvents: ids.length },
      });
      const r = await recomputeEvents(deps, ids);
      // Aunque nada cambie de destino, «Horas» rehace las líneas del día ya abierto.
      if (r.written === 0) await deps.daysChanged?.([{ personId, day }]);
      return ok({ recomputed: r.written });
    },

    async setActiveContext(personId, target, options = {}) {
      const at = clock.now();
      if (options.until && options.until <= at) return err({ kind: "invalid_window" });
      if (!(await targetExists(target))) return err({ kind: "unknown_target" });
      const until = options.until ?? startOfDay(addDays(dayOf(at), 1));
      await repository.replaceActiveContext(
        personId,
        { deviceId: options.deviceId ?? null, target, until },
        at,
      );
      await audit.record({
        actorPersonId: personId,
        action: "attribution.set_active_context",
        entityType: target.kind,
        entityId: target.id,
        payload: { until: until.toISOString() },
      });
      return ok({ until });
    },

    async clearActiveContext(personId) {
      await repository.replaceActiveContext(personId, null, clock.now());
    },

    resolveNow: resolveNow(deps),

    attributionsFor: (ids) => repository.current(ids),
  };
};
