// `GET /v1/dashboards/projects` (09 § Dashboards, D20): Proyectos. Los meses cerrados salen de sus
// snapshots y los abiertos de lo vivo (D200); los nombres de personas, solo para managers (D10).
import {
  type Clock,
  type Day,
  dayOf,
  type Id,
  type Period,
  periodOf,
} from "../../../shared/kernel/index.ts";
import {
  type AmountMode,
  monthsOf,
  type PeriodRange,
  type ProjectCostRow,
  type ProjectDayRow,
  type ProjectHoursRow,
  type ProjectNames,
  type ProjectsSummary,
  previousRange,
  projectsSummary,
} from "../domain/projects.ts";
import type { ReadingThresholds } from "../domain/reading-rules.ts";

export interface ProjectsRepository {
  /** Gasto del periodo: la última versión del snapshot de cada mes cerrado y lo vivo del resto. */
  costs(range: PeriodRange): Promise<ProjectCostRow[]>;
  /** Horas de Redmine: las congeladas de los meses cerrados y las vivas del resto. */
  hours(range: PeriodRange): Promise<ProjectHoursRow[]>;
  /** Gasto por día, siempre de lo vivo: el snapshot no guarda el día. */
  days(range: PeriodRange): Promise<ProjectDayRow[]>;
  names(ids: {
    readonly clients: readonly string[];
    readonly projects: readonly string[];
    readonly chargeCodes: readonly string[];
    readonly workItems: readonly string[];
    readonly persons: readonly string[];
  }): Promise<ProjectNames>;
}

export interface ProjectsDashboard extends ProjectsSummary {
  readonly range: PeriodRange;
  readonly today: Day;
  readonly mode: AmountMode;
  /** `closed`: todos los meses cerrados, cifras definitivas. */
  readonly status: "open" | "closed";
  /**
   * Solo para managers (D198): el mes cuyo informe enlaza cada cliente, el último cerrado o, si aún
   * no hay ninguno, el borrador del mes en curso. Nulo para el resto.
   */
  readonly report: { readonly period: Period; readonly status: "open" | "closed" } | null;
  /** Si se enseña «Por persona». */
  readonly withPersons: boolean;
}

export type GetProjectsDashboard = (
  viewer: { readonly personId: Id<"Person">; readonly manager: boolean },
  query: { readonly range: PeriodRange; readonly mode: AmountMode },
) => Promise<ProjectsDashboard>;

const present = (ids: readonly (string | null)[]): string[] => [
  ...new Set(ids.filter((id): id is string => id !== null)),
];

export const getProjectsDashboard =
  (deps: {
    repository: ProjectsRepository;
    closedPeriods: () => Promise<ReadonlySet<Period>>;
    /** Mes del lanzamiento (D179): antes no hay periodo con el que comparar (D201). */
    launch: Period | null;
    thresholds: ReadingThresholds;
    clock: Clock;
  }): GetProjectsDashboard =>
  async (viewer, { range, mode }) => {
    const now = deps.clock.now();
    const before = previousRange(range);
    const comparable = deps.launch === null || before.from >= deps.launch;
    const [closed, costs, hours, days, previousCosts, previousHours] = await Promise.all([
      deps.closedPeriods(),
      deps.repository.costs(range),
      deps.repository.hours(range),
      deps.repository.days(range),
      comparable ? deps.repository.costs(before) : [],
      comparable ? deps.repository.hours(before) : [],
    ]);
    const names = await deps.repository.names({
      clients: present([...costs, ...hours].map((r) => r.clientId)),
      projects: present([...costs, ...hours].map((r) => r.projectId)),
      chargeCodes: present([...costs, ...hours].map((r) => r.chargeCodeId)),
      workItems: present(costs.map((r) => r.workItemId)),
      persons: viewer.manager ? present(costs.map((r) => r.personId)) : [],
    });
    const isClosed = (period: Period) => closed.has(period);
    const lastClosed = [...closed].sort().at(-1) ?? null;
    return {
      range,
      today: dayOf(now),
      mode,
      status: monthsOf(range).every(isClosed) ? "closed" : "open",
      report: !viewer.manager
        ? null
        : lastClosed
          ? { period: lastClosed, status: "closed" }
          : { period: periodOf(now), status: "open" },
      withPersons: viewer.manager,
      ...projectsSummary({
        mode,
        costs,
        hours,
        days,
        previous: comparable ? { range: before, costs: previousCosts, hours: previousHours } : null,
        names,
        thresholds: deps.thresholds,
      }),
    };
  };
