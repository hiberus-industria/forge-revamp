import {
  addDays,
  type Clock,
  type CloseCountdown,
  closeCountdown,
  compareDecimal,
  type Day,
  type Decimal,
  dayOf,
  type Id,
  startOfDay,
  type WorkCalendar,
} from "../../../shared/kernel/index.ts";
import { type MonthSpend, mondayOf, monthOfWeek, monthSpend } from "../domain/month-spend.ts";
import {
  classifyIssue,
  type IssueWindow,
  issueWindow,
  type WeekIssue,
} from "../domain/week-issues.ts";
import type { PendingDaysOf, ReportingRepository } from "./ports.ts";

/** Lo que queda en «Horas» (D167): la acción principal de Tu trabajo. */
export interface HomePending {
  /** Días pasados sin confirmar, del más antiguo al más reciente. */
  readonly unconfirmed: readonly Day[];
  /** Minutos y coste de esos días: lo que queda sin enviar a Redmine. */
  readonly minutes: number;
  readonly costEur: Decimal;
  /** Días confirmados con algún envío rechazado. */
  readonly rejected: readonly Day[];
}

/** `GET /v1/dashboards/home` (09 § Dashboards): gasto del mes (P2.2b) y lo de P2.4b (D165). */
export interface HomeDashboard {
  /** Lunes de la semana pedida. */
  readonly week: Day;
  readonly today: Day;
  readonly pending: HomePending;
  /** Cuenta atrás al cierre (D164); nula fuera de su ventana. */
  readonly close: CloseCountdown | null;
  readonly issues: { readonly window: IssueWindow; readonly items: readonly WeekIssue[] };
  readonly spend: MonthSpend;
}

export type GetHomeDashboard = (personId: Id<"Person">, week: Day | null) => Promise<HomeDashboard>;

/** De más a menos coste. */
const byCost = (a: WeekIssue, b: WeekIssue): number => compareDecimal(b.costEur, a.costEur);

export const getHomeDashboard =
  (deps: {
    repository: ReportingRepository;
    pendingDays: PendingDaysOf;
    calendar: WorkCalendar;
    clock: Clock;
  }): GetHomeDashboard =>
  async (personId, week) => {
    const today = dayOf(deps.clock.now());
    const monday = week ?? mondayOf(today);
    const period = monthOfWeek(monday, today);
    const costs = await deps.repository.dailyCosts(personId, period);
    const confirmed = await deps.repository.confirmedDays(personId, period);

    const pendingDays = await deps.pendingDays(personId);
    const unconfirmed = pendingDays.unconfirmed.map((d) => d.day);

    const window = issueWindow(monday, today);
    const bounds = { startsAt: startOfDay(monday), endsAt: startOfDay(addDays(monday, 7)) };
    const candidates = await deps.repository.weekIssues(personId, bounds);
    const kinds = new Map(candidates.map((c) => [c.id, classifyIssue(c, bounds)]));
    const listed = candidates.filter((c) => kinds.get(c.id) !== null);
    const sessions = await deps.repository.issueSessions(
      personId,
      listed.map((c) => c.id),
      { startsAt: startOfDay(window.from), endsAt: startOfDay(addDays(window.to, 1)) },
    );
    const items = listed
      .map(
        ({ stateReason: _s, usedInWeek: _u, ...c }): WeekIssue => ({
          ...c,
          delivered: kinds.get(c.id) === "delivered",
          sessions: sessions.get(c.id) ?? [],
        }),
      )
      .sort(byCost);

    return {
      week: monday,
      today,
      pending: {
        unconfirmed,
        minutes: pendingDays.unconfirmed.reduce((sum, d) => sum + d.minutes, 0),
        costEur: await deps.repository.costOnDays(personId, unconfirmed),
        rejected: pendingDays.rejected,
      },
      close: closeCountdown(deps.calendar, today),
      issues: { window, items },
      spend: monthSpend({ period, today, costs, calendar: deps.calendar, confirmed }),
    };
  };
