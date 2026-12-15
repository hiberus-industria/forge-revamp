// API pública del módulo reporting (03): lecturas para los dashboards; solo lee de los demás.
import type { Database } from "../../shared/db/client.ts";
import type { Clock, WorkCalendar } from "../../shared/kernel/index.ts";
import type { TeamHealth } from "../identity/index.ts";
import { healthRoutes } from "./adapters/in/health-http.ts";
import { dashboardRoutes } from "./adapters/in/http.ts";
import { postgresHealthRepository } from "./adapters/out/postgres-health-repository.ts";
import { postgresReportingRepository } from "./adapters/out/postgres-reporting-repository.ts";
import { type Health, health } from "./application/health.ts";
import { getHomeDashboard } from "./application/home.ts";
import type { PendingDaysOf, PersonExists } from "./application/ports.ts";
import type { SweepRule } from "./domain/server-health.ts";

export type { Health, HealthReport } from "./application/health.ts";
export type { HomeDashboard } from "./application/home.ts";
export type { PendingDays, PendingDaysOf, PersonExists } from "./application/ports.ts";
export type { SweepRule } from "./domain/server-health.ts";

const EMPTY_TEAM: TeamHealth = {
  versions: [],
  devices: [],
  resyncs: [],
  attention: 0,
  rereadable: [],
  minCliVersion: "0.0.0",
};

export interface ReportingModule {
  /** `/v1/dashboards/*`. */
  readonly routes: {
    readonly dashboards: ReturnType<typeof dashboardRoutes>;
    /** `/v1/admin/health` (manager). */
    readonly health: ReturnType<typeof healthRoutes>;
  };
  readonly health: Health;
}

export const createReportingModule = (deps: {
  db: Database;
  calendar: WorkCalendar;
  clock: Clock;
  personExists: PersonExists;
  /** Lo pendiente de «Horas» (timesheets, D167); se lee al llamar. */
  pendingDays: PendingDaysOf;
  /** La parte de Salud de identity; se lee al llamar. Sin ella, un equipo vacío. */
  team?: () => Promise<TeamHealth>;
  /** Cada cuánto debe terminar bien cada job periódico (D171). Sin ellas, ninguno. */
  sweepRules?: readonly SweepRule[];
}): ReportingModule => {
  const repository = postgresReportingRepository(deps.db);
  const home = getHomeDashboard({
    repository,
    pendingDays: deps.pendingDays,
    calendar: deps.calendar,
    clock: deps.clock,
  });
  const serverHealth = health({
    repository: postgresHealthRepository(deps.db),
    team: deps.team ?? (async () => EMPTY_TEAM),
    rules: deps.sweepRules ?? [],
    calendar: deps.calendar,
    clock: deps.clock,
  });
  return {
    routes: {
      dashboards: dashboardRoutes({ home, personExists: deps.personExists }),
      health: healthRoutes(serverHealth),
    },
    health: serverHealth,
  };
};
