import {
  addDecimal,
  type Clock,
  type CloseCountdown,
  type CloseState,
  closeCountdown,
  type Day,
  DECIMAL_ZERO,
  type Decimal,
  dayOf,
  type Id,
  type Period,
  type WorkCalendar,
} from "../../../shared/kernel/index.ts";
import { monthSpend, type SubscriptionSpend } from "../domain/month-spend.ts";
import type { PendingDaysOf, ReportingRepository } from "./ports.ts";

/** Una tarea del gestor tal como la enseña el CLI. */
export interface ContextChargeCode {
  readonly id: string;
  /** Número en el gestor (`4821`); nulo si aún no tiene vínculo. */
  readonly number: string | null;
  readonly name: string;
  readonly projectName: string;
  readonly clientName: string;
}

/** Una issue tal como la enseña el CLI. */
export interface ContextWorkItem {
  readonly id: string;
  readonly repository: string;
  readonly number: number;
  readonly title: string;
}

/** Dónde se imputaría ahora un uso en ese repo y rama (lo da timesheets con attribution). */
export interface ContextTarget {
  readonly status: "resolved" | "unresolved";
  readonly source: "manual" | "active_context" | "work_item" | null;
  readonly chargeCode: ContextChargeCode | null;
  readonly workItem: ContextWorkItem | null;
  readonly workItemSource: "manual" | "active_context" | "branch" | null;
}

export interface ContextQuery {
  readonly deviceId: string | null;
  readonly repo: string | null;
  readonly branch: string | null;
}

export type ContextTargetOf = (
  personId: Id<"Person">,
  query: ContextQuery,
) => Promise<ContextTarget>;

/**
 * `GET /v1/me/context` (05 § Contexto para statusline / toast): lo que la statusline, el toast y
 * `forge status` enseñan, para que el daemon lo guarde y el CLI responda sin red.
 */
export interface MeContext {
  readonly today: Day;
  readonly target: ContextTarget;
  /** Gasto de hoy de la persona (todas las tareas), en euros exactos (D142). */
  readonly todayEur: Decimal;
  /** Gasto del mes por suscripción (`forge status`). */
  readonly month: {
    readonly period: Period;
    readonly totalEur: Decimal;
    readonly subscriptions: readonly SubscriptionSpend[];
  };
  /** Días pasados con actividad sin confirmar, del más antiguo al más reciente (05 § Recordatorio). */
  readonly unconfirmed: readonly Day[];
  /** Cuenta atrás a la fecha objetivo de cierre (D50, D100); nula fuera de su ventana. */
  readonly close: CloseCountdown | null;
}

export type GetMeContext = (personId: Id<"Person">, query: ContextQuery) => Promise<MeContext>;

export const getMeContext =
  (deps: {
    repository: Pick<ReportingRepository, "dailyCosts">;
    pendingDays: PendingDaysOf;
    targetOf: ContextTargetOf;
    calendar: WorkCalendar;
    /** Meses cerrados y primero que se cierra: la cuenta atrás (D196). */
    closeState: () => Promise<CloseState>;
    clock: Clock;
  }): GetMeContext =>
  async (personId, query) => {
    const today = dayOf(deps.clock.now());
    const period = today.slice(0, 7) as Period;
    const [target, costs, pending] = await Promise.all([
      deps.targetOf(personId, query),
      deps.repository.dailyCosts(personId, period),
      deps.pendingDays(personId),
    ]);
    const spend = monthSpend({
      period,
      today,
      costs,
      calendar: deps.calendar,
      confirmed: new Set(),
    });
    return {
      today,
      target,
      todayEur: costs
        .filter((c) => c.day === today)
        .reduce((sum, c) => addDecimal(sum, c.costEur), DECIMAL_ZERO),
      month: { period, totalEur: spend.totalEur, subscriptions: spend.subscriptions },
      unconfirmed: pending.unconfirmed.map((d) => d.day),
      close: closeCountdown(deps.calendar, today, await deps.closeState()),
    };
  };
