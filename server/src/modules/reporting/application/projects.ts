// `GET /v1/dashboards/projects` (09 § Dashboards, D20): Proyectos. Los meses cerrados salen de sus
// snapshots y los abiertos de lo vivo (D200); los nombres de personas, solo para managers (D10).
import {
  type Clock,
  type Day,
  dayOf,
  type Id,
  isPeriodBeforeLaunch,
  type Period,
  periodOf,
} from "../../../shared/kernel/index.ts";
import {
  type AmountMode,
  comparableRange,
  monthsOf,
  type PeriodRange,
  type ProjectCostRow,
  type ProjectDayRow,
  type ProjectHoursRow,
  type ProjectNames,
  type ProjectsSummary,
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
  /**
   * Si se enseña el gasto por día: no, si el periodo incluye un mes cerrado anterior al lanzamiento.
   * Su total sale del snapshot, pero el día, de unos usos que ya no están (D214).
   */
  readonly withDays: boolean;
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
    /** Fecha de lanzamiento (D179): decide si hay periodo con el que comparar (D201) y gasto por día (D214). */
    launch: Date | null;
    thresholds: ReadingThresholds;
    clock: Clock;
  }): GetProjectsDashboard =>
  async (viewer, { range, mode }) => {
    const now = deps.clock.now();
    const previous = comparableRange(range, deps.launch);
    const closed = await deps.closedPeriods();
    const launchMonth = deps.launch ? periodOf(deps.launch) : null;
    const withDays = !monthsOf(range).some(
      (p) => closed.has(p) && isPeriodBeforeLaunch(p, launchMonth),
    );
    const [costs, hours, days, previousCosts, previousHours] = await Promise.all([
      deps.repository.costs(range),
      deps.repository.hours(range),
      withDays ? deps.repository.days(range) : [],
      previous ? deps.repository.costs(previous) : [],
      previous ? deps.repository.hours(previous) : [],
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
      withDays,
      withPersons: viewer.manager,
      ...projectsSummary({
        mode,
        costs,
        hours,
        days,
        previous: previous ? { range: previous, costs: previousCosts, hours: previousHours } : null,
        names,
        thresholds: deps.thresholds,
      }),
    };
  };
