import {
  type Clock,
  type Day,
  dayOf,
  type Id,
  type WorkCalendar,
} from "../../../shared/kernel/index.ts";
import { type MonthSpend, mondayOf, monthOfWeek, monthSpend } from "../domain/month-spend.ts";
import type { ReportingRepository } from "./ports.ts";

/** `GET /v1/dashboards/home` (09 § Dashboards). P2.2b solo trae el gasto del mes (D82). */
export interface HomeDashboard {
  /** Lunes de la semana pedida. */
  readonly week: Day;
  readonly today: Day;
  readonly spend: MonthSpend;
}

export type GetHomeDashboard = (personId: Id<"Person">, week: Day | null) => Promise<HomeDashboard>;

export const getHomeDashboard =
  (deps: {
    repository: ReportingRepository;
    calendar: WorkCalendar;
    clock: Clock;
  }): GetHomeDashboard =>
  async (personId, week) => {
    const today = dayOf(deps.clock.now());
    const monday = week ?? mondayOf(today);
    const period = monthOfWeek(monday, today);
    const costs = await deps.repository.dailyCosts(personId, period);
    const confirmed = await deps.repository.confirmedDays(personId, period);
    return {
      week: monday,
      today,
      spend: monthSpend({ period, today, costs, calendar: deps.calendar, confirmed }),
    };
  };
