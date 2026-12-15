// API pública del módulo reporting (03): lecturas para los dashboards; solo lee de los demás.
import type { Database } from "../../shared/db/client.ts";
import type { Clock, WorkCalendar } from "../../shared/kernel/index.ts";
import { dashboardRoutes } from "./adapters/in/http.ts";
import { postgresReportingRepository } from "./adapters/out/postgres-reporting-repository.ts";
import { getHomeDashboard } from "./application/home.ts";
import type { PendingDaysOf, PersonExists } from "./application/ports.ts";

export type { HomeDashboard } from "./application/home.ts";
export type { PendingDays, PendingDaysOf, PersonExists } from "./application/ports.ts";

export interface ReportingModule {
  /** `/v1/dashboards/*`. */
  readonly routes: { readonly dashboards: ReturnType<typeof dashboardRoutes> };
}

export const createReportingModule = (deps: {
  db: Database;
  calendar: WorkCalendar;
  clock: Clock;
  personExists: PersonExists;
  /** Lo pendiente de «Horas» (timesheets, D167); se lee al llamar. */
  pendingDays: PendingDaysOf;
}): ReportingModule => {
  const repository = postgresReportingRepository(deps.db);
  const home = getHomeDashboard({
    repository,
    pendingDays: deps.pendingDays,
    calendar: deps.calendar,
    clock: deps.clock,
  });
  return { routes: { dashboards: dashboardRoutes({ home, personExists: deps.personExists }) } };
};
