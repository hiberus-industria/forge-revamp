// API pública del módulo reporting (03): lecturas para los dashboards; solo lee de los demás.
import type { Database } from "../../shared/db/client.ts";
import {
  type Clock,
  type CloseState,
  type Id,
  type Period,
  periodOf,
  type WorkCalendar,
} from "../../shared/kernel/index.ts";
import type { SweepRecorder } from "../../shared/sweeps/index.ts";
import type { TeamHealth } from "../identity/index.ts";
import { clientReportRoutes } from "./adapters/in/client-report-http.ts";
import { healthRoutes } from "./adapters/in/health-http.ts";
import { contextRoutes, dashboardRoutes } from "./adapters/in/http.ts";
import { projectsRoutes } from "./adapters/in/projects-http.ts";
import { teamRoutes } from "./adapters/in/team-http.ts";
import { workItemRoutes, workItemsDashboardRoutes } from "./adapters/in/work-units-http.ts";
import { postgresClientReportRepository } from "./adapters/out/postgres-client-report-repository.ts";
import { postgresHealthRepository } from "./adapters/out/postgres-health-repository.ts";
import { postgresPrCommentRepository } from "./adapters/out/postgres-pr-comments.ts";
import { postgresProjectsRepository } from "./adapters/out/postgres-projects-repository.ts";
import { postgresReadModels } from "./adapters/out/postgres-read-models.ts";
import { postgresReportingRepository } from "./adapters/out/postgres-reporting-repository.ts";
import { postgresTeamRepository } from "./adapters/out/postgres-team-repository.ts";
import { postgresWorkUnitRepository } from "./adapters/out/postgres-work-unit-repository.ts";
import { getClientReport } from "./application/client-report.ts";
import { type ContextTarget, type ContextTargetOf, getMeContext } from "./application/context.ts";
import { type Health, health } from "./application/health.ts";
import { getHomeDashboard } from "./application/home.ts";
import type { PendingDaysOf, PersonExists } from "./application/ports.ts";
import {
  type PrCommentLabelsConfig,
  type PrCommentResult,
  type PullRequestComments,
  publishPrComments,
} from "./application/pr-comments.ts";
import { getProjectsDashboard } from "./application/projects.ts";
import { type RefreshResult, refreshReadModels } from "./application/refresh.ts";
import { getTeamDashboard } from "./application/team.ts";
import {
  annotateWeekIssues,
  getWorkItems,
  getWorkUnit,
  type WorkUnitsConfig,
} from "./application/work-units.ts";
import { DEFAULT_THRESHOLDS, type ReadingThresholds } from "./domain/reading-rules.ts";
import type { SweepRule } from "./domain/server-health.ts";
import { normalsFor, typeNormals } from "./domain/work-units.ts";

export type {
  ContextQuery,
  ContextTarget,
  ContextTargetOf,
  MeContext,
} from "./application/context.ts";
export type { Health, HealthReport } from "./application/health.ts";
export type { HomeDashboard } from "./application/home.ts";
export type { PendingDays, PendingDaysOf, PersonExists } from "./application/ports.ts";
export {
  type ChargeCodeRef,
  PR_COMMENT_JOB,
  type PrCommentLabelsConfig,
  type PrCommentResult,
  type PullRequestCommentError,
  type PullRequestComments,
} from "./application/pr-comments.ts";
export { REFRESH_JOB, type RefreshResult } from "./application/refresh.ts";
export { formatEur, PR_COST_MARKER } from "./domain/pr-comment.ts";
export { DEFAULT_THRESHOLDS, type ReadingThresholds } from "./domain/reading-rules.ts";
export type { SweepRule } from "./domain/server-health.ts";

/** Tipo de issue de GitHub de la tabla «Feature por persona» de Equipo (11 § 5.4). */
const PERSON_TABLE_TYPE = "Feature";

const NO_TARGET: ContextTarget = {
  status: "unresolved",
  source: null,
  chargeCode: null,
  workItem: null,
  workItemSource: null,
};

const EMPTY_TEAM: TeamHealth = {
  tools: [],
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
    /** `/v1/work-items/{id}/unit` (la ficha). */
    readonly workItems: ReturnType<typeof workItemRoutes>;
    /** `/v1/admin/health` (manager). */
    readonly health: ReturnType<typeof healthRoutes>;
    /** `/v1/me/context` (statusline, toast y `forge status`). */
    readonly context: ReturnType<typeof contextRoutes>;
    /** `/v1/reports/clients/{id}` (manager): informe de cliente (P3.3a). */
    readonly reports: ReturnType<typeof clientReportRoutes>;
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
  /** Dónde se imputaría ahora un uso (timesheets con attribution). Sin él, siempre «sin tarea». */
  targetOf?: ContextTargetOf;
  /** La parte de Salud de identity; se lee al llamar. Sin ella, un equipo vacío. */
  team?: () => Promise<TeamHealth>;
  /** Cada cuánto debe terminar bien cada job periódico (D171). Sin ellas, ninguno. */
  sweepRules?: readonly SweepRule[];
  /** Fecha de lanzamiento (D179): issues entregadas desde ella. Sin ella, sin corte. */
  launch?: Date | null;
  /** Umbrales de las reglas de lectura (11 § 9); por defecto, los del documento. */
  thresholds?: ReadingThresholds;
  /** Meses cerrados (periods): la cuenta atrás al cierre (D196). Sin ellos, todos abiertos. */
  closedPeriods?: () => Promise<ReadonlySet<Period>>;
}): ReportingModule => {
  const launchPeriod = deps.launch ? periodOf(deps.launch) : null;
  const closedPeriods = deps.closedPeriods ?? (async () => new Set<Period>());
  const closeState = async (): Promise<CloseState> => ({
    closed: await closedPeriods(),
    first: launchPeriod,
  });
  const repository = postgresReportingRepository(deps.db);
  const units = {
    repository: postgresWorkUnitRepository(deps.db),
    config: {
      launch: deps.launch ?? null,
      thresholds: deps.thresholds ?? DEFAULT_THRESHOLDS,
    } satisfies WorkUnitsConfig,
    clock: deps.clock,
  };
  const home = getHomeDashboard({
    repository,
    pendingDays: deps.pendingDays,
    calendar: deps.calendar,
    closeState,
    launch: units.config.launch,
    clock: deps.clock,
    annotate: annotateWeekIssues(units),
  });
  const projects = getProjectsDashboard({
    repository: postgresProjectsRepository(deps.db),
    closedPeriods,
    launch: units.config.launch,
    thresholds: units.config.thresholds,
    clock: deps.clock,
  });
  const team = getTeamDashboard({
    units: units.repository,
    team: postgresTeamRepository(deps.db),
    closedPeriods,
    launch: units.config.launch,
    personType: PERSON_TABLE_TYPE,
    thresholds: units.config.thresholds,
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
      dashboards: dashboardRoutes({ home, personExists: deps.personExists })
        .route(
          "/work-items",
          workItemsDashboardRoutes({ list: getWorkItems(units), clock: deps.clock }),
        )
        .route("/projects", projectsRoutes({ get: projects, clock: deps.clock }))
        .route(
          "/team",
          teamRoutes({ get: team, personExists: deps.personExists, clock: deps.clock }),
        ),
      workItems: workItemRoutes(getWorkUnit(units)),
      health: healthRoutes(serverHealth),
      reports: clientReportRoutes(getClientReport(postgresClientReportRepository(deps.db))),
      context: contextRoutes(
        getMeContext({
          repository,
          pendingDays: deps.pendingDays,
          targetOf: deps.targetOf ?? (async () => NO_TARGET),
          calendar: deps.calendar,
          closeState,
          clock: deps.clock,
        }),
      ),
    },
    health: serverHealth,
  };
};

/**
 * Comentario de coste de las PRs (job `reporting.prComment`, worker): con ids, solo esas PRs (al
 * mergearse); con `null`, todas las vivas.
 */
export const createPrComments = (deps: {
  db: Database;
  comments: PullRequestComments;
  labels: PrCommentLabelsConfig;
  sweeps: SweepRecorder;
  clock: Clock;
  /**
   * Fecha de lanzamiento: lo normal de cada tipo cuenta las entregadas desde ella (D179) y las PRs
   * creadas antes no se tocan (D214).
   */
  launch?: Date | null;
  thresholds?: ReadingThresholds;
  /** URL pública de la SPA (`https://forge.example.com`); sin ella, la referencia va sin enlace. */
  webUrl?: string | null;
}): ((ids: readonly Id<"ChangeRequest">[] | null) => Promise<PrCommentResult>) => {
  const units = postgresWorkUnitRepository(deps.db);
  const base = deps.webUrl?.replace(/\/+$/, "") ?? null;
  return publishPrComments({
    repository: postgresPrCommentRepository(deps.db),
    comments: deps.comments,
    labels: deps.labels,
    sweeps: deps.sweeps,
    clock: deps.clock,
    launch: deps.launch ?? null,
    reference: {
      async costMedians() {
        const normals = typeNormals(await units.workUnits(null), {
          launch: deps.launch ?? null,
          now: deps.clock.now(),
          thresholds: deps.thresholds ?? DEFAULT_THRESHOLDS,
        });
        return (type) => normalsFor(normals, type).cost.median;
      },
      fichaUrl: (id) => (base ? `${base}/work-items/${id}` : null),
    },
  });
};

/** Job `reporting.refresh` (worker): rehace las vistas materializadas si algo cambió. */
export const createReadModelRefresh = (deps: {
  db: Database;
  sweeps: SweepRecorder;
}): ((options?: { force?: boolean }) => Promise<RefreshResult>) =>
  refreshReadModels({ models: postgresReadModels(deps.db), sweeps: deps.sweeps });
