// Proyectos (D20, 11 § 5 y § 6): gasto en IA por cliente y proyecto frente a sus horas de Redmine,
// con sus notas (P1 variación, P2 concentración). Puro: recibe filas ya leídas (snapshot o vivo).
import {
  addDecimal,
  compareDecimal,
  type Day,
  DECIMAL_ZERO,
  type Decimal,
  divDecimal,
  isPositive,
  nextPeriod,
  type Period,
  previousPeriod,
  startOfDay,
} from "../../../shared/kernel/index.ts";
import type { ReadingThresholds } from "./reading-rules.ts";

/** Coste para Hiberus o tarifa API (D3, D97): la cifra que se enseña y se ordena. */
export type AmountMode = "cost" | "api";

/** Meses naturales en Madrid, los dos incluidos (09 § Periodos de los filtros). */
export interface PeriodRange {
  readonly from: Period;
  readonly to: Period;
}

/** Gasto de un periodo por sus dimensiones; `projectId` nulo = sin imputar. */
export interface ProjectCostRow {
  readonly clientId: string | null;
  readonly projectId: string | null;
  readonly chargeCodeId: string | null;
  readonly workItemId: string | null;
  readonly personId: string;
  readonly toolKind: string;
  readonly costEur: Decimal;
  readonly apiCostEur: Decimal | null;
  readonly events: number;
}

export interface ProjectHoursRow {
  readonly clientId: string;
  readonly projectId: string;
  /** Nulo: horas del proyecto sin tarea en Redmine. */
  readonly chargeCodeId: string | null;
  readonly hours: Decimal;
}

export interface ProjectDayRow {
  readonly projectId: string;
  readonly day: Day;
  readonly costEur: Decimal;
  readonly apiCostEur: Decimal | null;
}

export interface ProjectNames {
  readonly clients: ReadonlyMap<string, string>;
  readonly projects: ReadonlyMap<string, string>;
  readonly chargeCodes: ReadonlyMap<string, { readonly name: string; readonly ref: string | null }>;
  readonly workItems: ReadonlyMap<
    string,
    { readonly repository: string; readonly number: number; readonly title: string }
  >;
  readonly persons: ReadonlyMap<string, string>;
}

/** Una tarea con ≥ 50 % del gasto del proyecto (P2). Partes de 0 a 1. */
export interface ConcentrationNote {
  readonly rule: "concentration";
  readonly facts: {
    readonly chargeCodeId: string;
    readonly name: string;
    readonly ref: string | null;
    readonly amountShare: number;
    /** Nula si el proyecto no tiene horas. */
    readonly hoursShare: number | null;
  };
}

/** La IA por hora cambia ≥ 25 % frente al periodo anterior (P1). */
export interface VariationNote {
  readonly rule: "variation";
  /** `change`: 0,26 = sube un 26 %. */
  readonly facts: { readonly change: number; readonly previous: PeriodRange };
}

export type ProjectNote = VariationNote | ConcentrationNote;

export interface ProjectTask {
  readonly chargeCodeId: string | null;
  /** Nulo: horas o gasto sin tarea. */
  readonly name: string | null;
  readonly ref: string | null;
  readonly amountEur: Decimal;
  readonly hours: Decimal;
  readonly eurPerHour: Decimal | null;
  readonly high: boolean;
}

export interface ProjectWorkItem {
  readonly workItemId: string;
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  readonly amountEur: Decimal;
  /** Reparto por herramienta, de más a menos (sin nombres de personas, D59). */
  readonly tools: readonly { readonly toolKind: string; readonly amountEur: Decimal }[];
}

export interface ProjectPerson {
  readonly personId: string;
  readonly name: string;
  readonly amountEur: Decimal;
}

export interface ProjectSpend {
  readonly projectId: string;
  readonly name: string;
  readonly amountEur: Decimal;
  readonly hours: Decimal;
  /** IA por hora; nula sin horas. */
  readonly eurPerHour: Decimal | null;
  /** Frente a la media del área: 0,56 = un 56 % más. Nula sin horas o sin media. */
  readonly overAverage: number | null;
  /** Más de un 30 % sobre la media: en rojo. */
  readonly high: boolean;
  readonly days: readonly { readonly day: Day; readonly amountEur: Decimal }[];
  /** P1 y P2, en ese orden (11 § 6). */
  readonly notes: readonly ProjectNote[];
  readonly tasks: readonly ProjectTask[];
  /** Las de más gasto. */
  readonly workItems: readonly ProjectWorkItem[];
  readonly persons: readonly ProjectPerson[];
}

export interface ClientSpend {
  readonly clientId: string;
  readonly name: string;
  readonly amountEur: Decimal;
  readonly projects: readonly ProjectSpend[];
}

export interface ProjectsSummary {
  readonly area: {
    readonly amountEur: Decimal;
    /** Gasto de los proyectos con horas: el numerador de la media (11 § 6). */
    readonly amountWithHoursEur: Decimal;
    readonly hours: Decimal;
    readonly eurPerHour: Decimal | null;
  };
  /** Usos valorados del periodo sin tarea: no son de ningún proyecto (D199). */
  readonly unattributed: { readonly amountEur: Decimal; readonly events: number };
  readonly clients: readonly ClientSpend[];
}

/** Issues con más gasto que se enseñan de cada proyecto. */
export const TOP_WORK_ITEMS = 5;

/** Decimales de la IA por hora: se redondea al presentar (D142). */
const RATE_SCALE = 6;

/** Los meses del periodo, en orden. */
export const monthsOf = (range: PeriodRange): Period[] => {
  const months: Period[] = [];
  for (let p = range.from; p <= range.to; p = nextPeriod(p)) months.push(p);
  return months;
};

/** Los mismos meses, desplazados: diciembre → noviembre; oct–dic → jul–sep. */
export const previousRange = (range: PeriodRange): PeriodRange => {
  let { from, to } = range;
  for (const _ of monthsOf(range)) {
    from = previousPeriod(from);
    to = previousPeriod(to);
  }
  return { from, to };
};

/**
 * El periodo anterior si se puede comparar con él (D201): solo si su primer día es el del
 * lanzamiento o posterior. Uno empezado sin Forge está incompleto.
 */
export const comparableRange = (range: PeriodRange, launch: Date | null): PeriodRange | null => {
  const previous = previousRange(range);
  const firstDay = startOfDay(`${previous.from}-01` as Day);
  return launch === null || firstDay >= launch ? previous : null;
};

const sum = <T>(rows: readonly T[], of: (r: T) => Decimal): Decimal =>
  rows.reduce((a, r) => addDecimal(a, of(r)), DECIMAL_ZERO);

const groupBy = <T>(rows: readonly T[], key: (r: T) => string): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const list = out.get(key(r));
    if (list) list.push(r);
    else out.set(key(r), [r]);
  }
  return out;
};

const perHour = (amount: Decimal, hours: Decimal): Decimal | null =>
  isPositive(hours) ? divDecimal(amount, hours, RATE_SCALE) : null;

const ratio = (a: Decimal, b: Decimal): number | null => {
  const r = divDecimal(a, b, 9);
  return r === null ? null : Number(r.value) / 10 ** r.scale;
};

const byAmount = (a: { amountEur: Decimal }, b: { amountEur: Decimal }): number =>
  compareDecimal(b.amountEur, a.amountEur);

/** De más a menos IA por hora; los proyectos sin horas, al final por gasto. */
const byRate = (a: ProjectSpend, b: ProjectSpend): number => {
  if (a.eurPerHour && b.eurPerHour) {
    return compareDecimal(b.eurPerHour, a.eurPerHour) || byAmount(a, b);
  }
  if (a.eurPerHour) return -1;
  if (b.eurPerHour) return 1;
  return byAmount(a, b);
};

const amountOf =
  (mode: AmountMode) =>
  (r: { costEur: Decimal; apiCostEur: Decimal | null }): Decimal =>
    mode === "cost" ? r.costEur : (r.apiCostEur ?? DECIMAL_ZERO);

/**
 * Arma Proyectos. Una fila por cliente y proyecto: un proyecto que cambió de cliente entre dos meses
 * del periodo sale en los dos, como en sus informes. `previous` nulo: no hay periodo con el que
 * comparar (anterior al lanzamiento, D201) y P1 no se evalúa.
 */
export const projectsSummary = (input: {
  readonly mode: AmountMode;
  readonly costs: readonly ProjectCostRow[];
  readonly hours: readonly ProjectHoursRow[];
  readonly days: readonly ProjectDayRow[];
  readonly previous: {
    readonly range: PeriodRange;
    readonly costs: readonly ProjectCostRow[];
    readonly hours: readonly ProjectHoursRow[];
  } | null;
  readonly names: ProjectNames;
  readonly thresholds: ReadingThresholds;
}): ProjectsSummary => {
  const { names, thresholds, previous } = input;
  const amount = amountOf(input.mode);
  const hoursOf = (h: ProjectHoursRow) => h.hours;
  const pair = (r: { clientId: string | null; projectId: string | null }) =>
    `${r.clientId}|${r.projectId}`;

  const attributed = input.costs.filter((c) => c.projectId !== null && c.clientId !== null);
  const unattributed = input.costs.filter((c) => c.projectId === null || c.clientId === null);
  const costsByProject = groupBy(attributed, pair);
  const hoursByProject = groupBy(input.hours, pair);
  const daysByProject = groupBy(input.days, (d) => d.projectId);
  const previousCosts = groupBy(previous?.costs ?? [], (c) => c.projectId ?? "");
  const previousHours = groupBy(previous?.hours ?? [], (h) => h.projectId);

  const keys = [...new Set([...costsByProject.keys(), ...hoursByProject.keys()])];
  const withHours = keys.filter((k) => isPositive(sum(hoursByProject.get(k) ?? [], hoursOf)));
  const amountWithHoursEur = withHours.reduce(
    (a, k) => addDecimal(a, sum(costsByProject.get(k) ?? [], amount)),
    DECIMAL_ZERO,
  );
  const hours = withHours.reduce(
    (a, k) => addDecimal(a, sum(hoursByProject.get(k) ?? [], hoursOf)),
    DECIMAL_ZERO,
  );
  const average = perHour(amountWithHoursEur, hours);
  /** Veces la media del área; los umbrales se comparan con este cociente, sin restar 1. */
  const timesAverage = (rate: Decimal | null): number | null =>
    rate && average ? ratio(rate, average) : null;
  const isHigh = (times: number | null) => times !== null && times > 1 + thresholds.projectRateOver;

  const variation = (projectId: string, rate: Decimal | null): VariationNote | null => {
    if (!previous || !rate) return null;
    const before = perHour(
      sum(previousCosts.get(projectId) ?? [], amount),
      sum(previousHours.get(projectId) ?? [], hoursOf),
    );
    const r = before ? ratio(rate, before) : null;
    const { projectVariation: by } = thresholds;
    if (r === null || (r < 1 + by && r > 1 - by)) return null;
    return { rule: "variation", facts: { change: r - 1, previous: previous.range } };
  };

  const concentration = (
    tasks: readonly ProjectTask[],
    total: Decimal,
    projectHours: Decimal,
  ): ConcentrationNote | null => {
    const spent = tasks.filter((t) => t.chargeCodeId !== null && isPositive(t.amountEur));
    const [top] = [...spent].sort(byAmount);
    if (spent.length < 2 || !top?.chargeCodeId) return null;
    const amountShare = ratio(top.amountEur, total);
    if (amountShare === null || amountShare < thresholds.projectConcentration) return null;
    return {
      rule: "concentration",
      facts: {
        chargeCodeId: top.chargeCodeId,
        name: top.name ?? "",
        ref: top.ref,
        amountShare,
        hoursShare: ratio(top.hours, projectHours),
      },
    };
  };

  const project = (key: string): ProjectSpend => {
    const costs = costsByProject.get(key) ?? [];
    const projectHoursRows = hoursByProject.get(key) ?? [];
    const projectId = costs[0]?.projectId ?? projectHoursRows[0]?.projectId ?? "";
    const amountEur = sum(costs, amount);
    const projectHours = sum(projectHoursRows, hoursOf);
    const eurPerHour = perHour(amountEur, projectHours);
    const times = timesAverage(eurPerHour);

    const taskCosts = groupBy(costs, (c) => c.chargeCodeId ?? "");
    const taskHours = groupBy(projectHoursRows, (h) => h.chargeCodeId ?? "");
    const tasks = [...new Set([...taskCosts.keys(), ...taskHours.keys()])]
      .map((id): ProjectTask => {
        const code = id ? names.chargeCodes.get(id) : undefined;
        const spent = sum(taskCosts.get(id) ?? [], amount);
        const worked = sum(taskHours.get(id) ?? [], hoursOf);
        const rate = perHour(spent, worked);
        return {
          chargeCodeId: id || null,
          name: code?.name ?? null,
          ref: code?.ref ?? null,
          amountEur: spent,
          hours: worked,
          eurPerHour: rate,
          high: isHigh(timesAverage(rate)),
        };
      })
      .sort((a, b) => byAmount(a, b) || compareDecimal(b.hours, a.hours));

    const workItems = [
      ...groupBy(
        costs.filter((c) => c.workItemId !== null),
        (c) => c.workItemId ?? "",
      ),
    ]
      .flatMap(([id, rows]): ProjectWorkItem[] => {
        const item = names.workItems.get(id);
        if (!item) return [];
        return [
          {
            workItemId: id,
            ...item,
            amountEur: sum(rows, amount),
            tools: [...groupBy(rows, (r) => r.toolKind)]
              .map(([toolKind, list]) => ({ toolKind, amountEur: sum(list, amount) }))
              .sort(byAmount),
          },
        ];
      })
      .filter((w) => isPositive(w.amountEur))
      .sort(byAmount)
      .slice(0, TOP_WORK_ITEMS);

    const persons = [...groupBy(costs, (c) => c.personId)]
      .map(([personId, rows]) => ({
        personId,
        name: names.persons.get(personId) ?? "Persona desconocida",
        amountEur: sum(rows, amount),
      }))
      .sort(byAmount);

    return {
      projectId,
      name: names.projects.get(projectId) ?? "Proyecto desconocido",
      amountEur,
      hours: projectHours,
      eurPerHour,
      overAverage: times === null ? null : times - 1,
      high: isHigh(times),
      days: (daysByProject.get(projectId) ?? [])
        .map((d) => ({ day: d.day, amountEur: amount(d) }))
        .sort((a, b) => (a.day < b.day ? -1 : 1)),
      notes: [
        variation(projectId, eurPerHour),
        concentration(tasks, amountEur, projectHours),
      ].filter((n) => n !== null),
      tasks,
      workItems,
      persons,
    };
  };

  const clients = [...groupBy(keys, (k) => k.split("|")[0] ?? "")]
    .map(([clientId, list]): ClientSpend => {
      const projects = list.map(project).sort(byRate);
      return {
        clientId,
        name: names.clients.get(clientId) ?? "Cliente desconocido",
        amountEur: sum(projects, (p) => p.amountEur),
        projects,
      };
    })
    // El cliente del proyecto con más IA por hora, primero: es el del titular (11 § 5).
    .sort((a, b) => byRate(a.projects[0] as ProjectSpend, b.projects[0] as ProjectSpend));

  return {
    area: {
      amountEur: sum(attributed, amount),
      amountWithHoursEur,
      hours,
      eurPerHour: average,
    },
    unattributed: {
      amountEur: sum(unattributed, amount),
      events: unattributed.reduce((n, r) => n + r.events, 0),
    },
    clients,
  };
};
