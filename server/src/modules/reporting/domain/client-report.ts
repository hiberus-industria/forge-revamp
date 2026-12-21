// Informe de cliente (D49, D69, D103, D195): coste de IA del mes por proyecto → tarea → issue →
// modelo, horas de Redmine y € de IA por hora. Puro: recibe filas ya leídas (snapshot o vivo).
import {
  addDecimal,
  compareDecimal,
  DECIMAL_ZERO,
  type Decimal,
  divDecimal,
  isPositive,
  type Period,
} from "../../../shared/kernel/index.ts";

/** Una fila de coste con las dimensiones del informe (sin persona: D10, D59). */
export interface ReportCostRow {
  readonly projectId: string;
  readonly chargeCodeId: string | null;
  readonly workItemId: string | null;
  readonly modelId: string | null;
  readonly costEur: Decimal;
  readonly apiCostEur: Decimal | null;
  readonly events: number;
  readonly unpricedEvents: number;
}

export interface ReportHoursRow {
  readonly projectId: string;
  readonly chargeCodeId: string | null;
  readonly hours: Decimal;
}

export interface ReportAdjustmentRow {
  readonly adjustsPeriod: Period;
  readonly projectId: string;
  readonly costEur: Decimal;
  readonly apiCostEur: Decimal | null;
}

export interface PullRequestRef {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly repository: string;
}

export interface ReportNames {
  readonly projects: ReadonlyMap<string, string>;
  readonly chargeCodes: ReadonlyMap<string, { readonly name: string; readonly ref: string | null }>;
  readonly workItems: ReadonlyMap<
    string,
    { readonly repository: string; readonly number: number; readonly title: string }
  >;
  readonly pullRequests: ReadonlyMap<string, readonly PullRequestRef[]>;
  readonly models: ReadonlyMap<string, string>;
}

export interface Totals {
  readonly costEur: Decimal;
  readonly apiCostEur: Decimal;
  readonly events: number;
  readonly unpricedEvents: number;
}

export interface ModelLine extends Totals {
  readonly modelId: string | null;
  readonly name: string;
}

export interface WorkItemLine extends Totals {
  readonly workItemId: string;
  readonly repository: string;
  readonly number: number | null;
  readonly title: string;
  readonly pullRequests: readonly PullRequestRef[];
  readonly models: readonly ModelLine[];
}

export interface TaskLine extends Totals {
  readonly chargeCodeId: string | null;
  readonly name: string;
  readonly ref: string | null;
  readonly hours: Decimal;
  readonly eurPerHour: Decimal | null;
  readonly workItems: readonly WorkItemLine[];
  /** Coste sin issue, por modelo. */
  readonly models: readonly ModelLine[];
}

export interface ProjectLine extends Totals {
  readonly projectId: string;
  readonly name: string;
  readonly hours: Decimal;
  readonly eurPerHour: Decimal | null;
  readonly tasks: readonly TaskLine[];
}

export interface AdjustmentLine {
  readonly adjustsPeriod: Period;
  readonly projectId: string;
  readonly projectName: string;
  readonly costEur: Decimal;
  readonly apiCostEur: Decimal;
}

export interface ClientReport {
  readonly totals: Totals & { readonly hours: Decimal; readonly eurPerHour: Decimal | null };
  readonly projects: readonly ProjectLine[];
  readonly adjustments: readonly AdjustmentLine[];
}

const ZERO: Totals = {
  costEur: DECIMAL_ZERO,
  apiCostEur: DECIMAL_ZERO,
  events: 0,
  unpricedEvents: 0,
};

const add = (a: Totals, r: Totals | ReportCostRow): Totals => ({
  costEur: addDecimal(a.costEur, r.costEur),
  apiCostEur: addDecimal(a.apiCostEur, r.apiCostEur ?? DECIMAL_ZERO),
  events: a.events + r.events,
  unpricedEvents: a.unpricedEvents + r.unpricedEvents,
});

const sum = (rows: readonly (Totals | ReportCostRow)[]): Totals => rows.reduce<Totals>(add, ZERO);

/** € de IA por hora con 2 decimales; nulo sin horas. */
export const perHour = (cost: Decimal, hours: Decimal): Decimal | null =>
  isPositive(hours) ? divDecimal(cost, hours, 2) : null;

const groupBy = <T>(rows: readonly T[], key: (r: T) => string): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const r of rows) out.set(key(r), [...(out.get(key(r)) ?? []), r]);
  return out;
};

const byCost = <T extends Totals>(a: T, b: T): number => compareDecimal(b.costEur, a.costEur);

const NO_TASK = "Sin tarea";

const modelsOf = (rows: readonly ReportCostRow[], names: ReportNames): ModelLine[] =>
  [...groupBy(rows, (r) => r.modelId ?? "")]
    .map(([id, list]) => ({
      modelId: id || null,
      name: (id && names.models.get(id)) || id || "Modelo desconocido",
      ...sum(list),
    }))
    .sort(byCost);

/** Arma el informe: un proyecto por fila, de más a menos coste (D49). */
export const buildClientReport = (input: {
  readonly costs: readonly ReportCostRow[];
  readonly hours: readonly ReportHoursRow[];
  readonly adjustments: readonly ReportAdjustmentRow[];
  readonly names: ReportNames;
}): ClientReport => {
  const { names } = input;
  const hoursOf = groupBy(input.hours, (h) => `${h.projectId}|${h.chargeCodeId ?? ""}`);
  const taskHours = (projectId: string, chargeCodeId: string | null): Decimal =>
    (hoursOf.get(`${projectId}|${chargeCodeId ?? ""}`) ?? []).reduce(
      (a, h) => addDecimal(a, h.hours),
      DECIMAL_ZERO,
    );
  const projectIds = new Set([
    ...input.costs.map((r) => r.projectId),
    ...input.hours.map((h) => h.projectId),
  ]);
  const projects: ProjectLine[] = [...projectIds]
    .map((projectId) => {
      const costs = input.costs.filter((r) => r.projectId === projectId);
      const taskIds = new Set([
        ...costs.map((r) => r.chargeCodeId ?? ""),
        ...input.hours.filter((h) => h.projectId === projectId).map((h) => h.chargeCodeId ?? ""),
      ]);
      const tasks: TaskLine[] = [...taskIds]
        .map((key) => {
          const chargeCodeId = key || null;
          const rows = costs.filter((r) => (r.chargeCodeId ?? "") === key);
          const hours = taskHours(projectId, chargeCodeId);
          const totals = sum(rows);
          const workItems = [
            ...groupBy(
              rows.filter((r) => r.workItemId),
              (r) => r.workItemId ?? "",
            ),
          ]
            .map(([id, list]) => {
              const w = names.workItems.get(id);
              return {
                workItemId: id,
                repository: w?.repository ?? "",
                number: w?.number ?? null,
                title: w?.title ?? "Issue desconocida",
                pullRequests: names.pullRequests.get(id) ?? [],
                models: modelsOf(list, names),
                ...sum(list),
              };
            })
            .sort(byCost);
          const cc = chargeCodeId ? names.chargeCodes.get(chargeCodeId) : undefined;
          return {
            chargeCodeId,
            name: cc?.name ?? NO_TASK,
            ref: cc?.ref ?? null,
            hours,
            eurPerHour: perHour(totals.costEur, hours),
            workItems,
            models: modelsOf(
              rows.filter((r) => !r.workItemId),
              names,
            ),
            ...totals,
          };
        })
        .sort(byCost);
      const totals = sum(tasks);
      const hours = tasks.reduce((a, t) => addDecimal(a, t.hours), DECIMAL_ZERO);
      return {
        projectId,
        name: names.projects.get(projectId) ?? "Proyecto desconocido",
        hours,
        eurPerHour: perHour(totals.costEur, hours),
        tasks,
        ...totals,
      };
    })
    .sort(byCost);
  const totals = sum(projects);
  const hours = projects.reduce((a, p) => addDecimal(a, p.hours), DECIMAL_ZERO);
  return {
    totals: { ...totals, hours, eurPerHour: perHour(totals.costEur, hours) },
    projects,
    adjustments: input.adjustments.map((a) => ({
      adjustsPeriod: a.adjustsPeriod,
      projectId: a.projectId,
      projectName: names.projects.get(a.projectId) ?? "Proyecto desconocido",
      costEur: a.costEur,
      apiCostEur: a.apiCostEur ?? DECIMAL_ZERO,
    })),
  };
};
