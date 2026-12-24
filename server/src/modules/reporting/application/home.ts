import {
  addDays,
  type Clock,
  type CloseCountdown,
  type CloseState,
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
import type { AnnotateWeekIssues, UnitAnnotation } from "./work-units.ts";

/** Una issue de «Tus issues» con lo que añade la unidad de trabajo (nula si aún no está en la vista). */
export type HomeIssue = WeekIssue & { readonly unit: UnitAnnotation | null };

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
  /** De quién es la semana (un manager puede abrir la de otra persona, D92). */
  readonly person: { readonly id: Id<"Person">; readonly name: string | null };
  /** Lunes de la semana pedida. */
  readonly week: Day;
  readonly today: Day;
  readonly pending: HomePending;
  /** Cuenta atrás al cierre (D164); nula fuera de su ventana. */
  readonly close: CloseCountdown | null;
  readonly issues: { readonly window: IssueWindow; readonly items: readonly HomeIssue[] };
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
    /** Meses cerrados y primero que se cierra: la cuenta atrás (D196). */
    closeState: () => Promise<CloseState>;
    /** Fecha de lanzamiento (D179): las issues cerradas antes no son entregadas. */
    launch: Date | null;
    clock: Clock;
    /** Hitos, lo normal y notas de la semana (P3.4a); sin él, ninguna anotación. */
    annotate?: AnnotateWeekIssues;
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
    const kinds = new Map(candidates.map((c) => [c.id, classifyIssue(c, bounds, deps.launch)]));
    const listed = candidates.filter((c) => kinds.get(c.id) !== null);
    const sessions = await deps.repository.issueSessions(
      personId,
      listed.map((c) => c.id),
      { startsAt: startOfDay(window.from), endsAt: startOfDay(addDays(window.to, 1)) },
    );
    const items = listed
      .map(
        ({ state: _s, stateReason: _r, usedInWeek: _u, ...c }): WeekIssue => ({
          ...c,
          delivered: kinds.get(c.id) === "delivered",
          sessions: sessions.get(c.id) ?? [],
        }),
      )
      .sort(byCost);
    const units = deps.annotate
      ? await deps.annotate(
          personId,
          bounds,
          items.map((i) => i.id),
        )
      : new Map<string, UnitAnnotation>();

    return {
      person: { id: personId, name: await deps.repository.personName(personId) },
      week: monday,
      today,
      pending: {
        unconfirmed,
        minutes: pendingDays.unconfirmed.reduce((sum, d) => sum + d.minutes, 0),
        costEur: await deps.repository.costOnDays(personId, unconfirmed),
        rejected: pendingDays.rejected,
      },
      close: closeCountdown(deps.calendar, today, await deps.closeState()),
      issues: { window, items: items.map((i) => ({ ...i, unit: units.get(i.id) ?? null })) },
      spend: monthSpend({ period, today, costs, calendar: deps.calendar, confirmed }),
    };
  };
