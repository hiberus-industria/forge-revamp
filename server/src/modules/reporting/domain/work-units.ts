import { type Decimal, plainDecimal } from "../../../shared/kernel/index.ts";
import {
  type Direction,
  daysBetween,
  hoursBetween,
  isDelivered,
  type Measured,
  measure,
  type Normal,
  normalOf,
  type ReadingThresholds,
} from "./reading-rules.ts";

/**
 * La issue como unidad de trabajo (D88, D90, D91): una fila de `reporting.mv_work_units`. Cuánto
 * costó (todos sus usos, D98), cómo se trabajó y qué salió (sus PRs).
 */
export interface WorkUnit {
  readonly workItemId: string;
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  /** Tipo de issue de GitHub; nulo = «Sin tipo» (D93), su propio grupo (D183). */
  readonly type: string | null;
  readonly state: string;
  readonly stateReason: string | null;
  readonly closedAt: Date | null;
  readonly chargeCodeId: string | null;
  readonly projectId: string | null;
  readonly clientId: string | null;
  readonly costEur: Decimal;
  readonly apiCostEur: Decimal;
  readonly calls: number;
  readonly firstUseAt: Date;
  readonly lastUseAt: Date;
  readonly sessions: number;
  readonly persons: number;
  readonly compactions: number;
  readonly userTurns: number;
  /** Algún uso con `initiator`: sin él no hay turnos (11 § 1). */
  readonly hasInitiator: boolean;
  readonly cacheRate: number | null;
  readonly subagentCostEur: Decimal;
  readonly peakContextPct: number | null;
  readonly highContextSessions: number;
  readonly effortDominant: string | null;
  readonly changeRequests: number;
  readonly mergedChangeRequests: number;
  readonly closedUnmerged: number;
  /** Etapas (D90): rama creada → lista → primera revisión → merge. */
  readonly branchCreatedAt: Date | null;
  readonly readyAt: Date | null;
  readonly firstReviewAt: Date | null;
  readonly mergedAt: Date | null;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly changedFiles: number | null;
  readonly commits: number | null;
  readonly reviewRounds: number;
  readonly ciRed: boolean;
  readonly reopenings: number;
  /** Horas Forge repartidas (D181), en minutos. */
  readonly forgeMinutes: number | null;
  /** Solo si la tarea tiene una única issue (D181). */
  readonly redmineHours: number | null;
  readonly estimatedHours: number | null;
}

/** Las medidas de «Frente a una <tipo> normal» (11 § 3), en el orden de la ficha. */
export const MEASURES = [
  "cost",
  "durationDays",
  "reviewRounds",
  "peakContextPct",
  "userTurns",
  "cacheRate",
  "subagentShare",
  "readyToMergeHours",
] as const;
export type MeasureKey = (typeof MEASURES)[number];

/** Hacia dónde está lo raro de cada medida (11 § 3): los subagentes son un dato, no un problema. */
const DIRECTION: Record<MeasureKey, Direction> = {
  cost: "above",
  durationDays: "above",
  reviewRounds: "above",
  peakContextPct: "above",
  userTurns: "above",
  cacheRate: "below",
  subagentShare: "none",
  readyToMergeHours: "above",
};

const toNumber = (d: Decimal): number => Number(plainDecimal(d));

/**
 * El valor de cada medida para una issue; nulo si no entra en la muestra de esa medida (D99: las de
 * la PR solo con una PR mergeada). En curso, la duración cuenta hasta `now` (D182).
 */
export const measuresOf = (u: WorkUnit, now: Date): Record<MeasureKey, number | null> => {
  const cost = toNumber(u.costEur);
  const merged = u.mergedChangeRequests > 0 && u.mergedAt !== null;
  const durationEnd = merged ? u.mergedAt : u.state === "open" ? now : null;
  return {
    cost,
    durationDays:
      u.branchCreatedAt && durationEnd ? daysBetween(u.branchCreatedAt, durationEnd) : null,
    reviewRounds: merged ? u.reviewRounds : null,
    peakContextPct: u.peakContextPct,
    userTurns: u.hasInitiator ? u.userTurns : null,
    cacheRate: u.cacheRate,
    subagentShare: cost > 0 ? toNumber(u.subagentCostEur) / cost : null,
    readyToMergeHours:
      merged && u.readyAt && u.mergedAt ? hoursBetween(u.readyAt, u.mergedAt) : null,
  };
};

/** Clave del grupo de un tipo: «Sin tipo» es un grupo más. */
export const typeKey = (type: string | null): string => type ?? "";

/** Inicio de la ventana de lo normal: `months` meses antes de `now` (D183, móviles). */
export const normalWindowStart = (now: Date, months: number): Date => {
  const start = new Date(now);
  start.setUTCMonth(start.getUTCMonth() - months);
  return start;
};

export type TypeNormals = ReadonlyMap<string, Record<MeasureKey, Normal>>;

/**
 * Lo normal de cada tipo (11 § 1): mediana de cada medida en las issues entregadas del tipo en la
 * ventana, con su propia muestra (D99) y al menos `minSample` (invariante 11).
 */
export const typeNormals = (
  units: readonly WorkUnit[],
  deps: { launch: Date | null; now: Date; thresholds: ReadingThresholds },
): TypeNormals => {
  const since = normalWindowStart(deps.now, deps.thresholds.normalWindowMonths);
  const values = new Map<string, Record<MeasureKey, number[]>>();
  for (const u of units) {
    const closed = u.closedAt;
    if (!isDelivered(u, deps.launch) || closed === null || closed < since || closed > deps.now) {
      continue;
    }
    const key = typeKey(u.type);
    const bucket =
      values.get(key) ??
      (Object.fromEntries(MEASURES.map((m) => [m, [] as number[]])) as Record<
        MeasureKey,
        number[]
      >);
    const m = measuresOf(u, deps.now);
    for (const k of MEASURES) {
      const v = m[k];
      if (v !== null) bucket[k].push(v);
    }
    values.set(key, bucket);
  }
  return new Map(
    [...values].map(([key, bucket]) => [
      key,
      Object.fromEntries(
        MEASURES.map((k) => [k, normalOf(bucket[k], deps.thresholds.minSample)]),
      ) as Record<MeasureKey, Normal>,
    ]),
  );
};

const EMPTY_NORMAL: Normal = { median: null, sample: 0 };

export const normalsFor = (normals: TypeNormals, type: string | null): Record<MeasureKey, Normal> =>
  normals.get(typeKey(type)) ??
  (Object.fromEntries(MEASURES.map((k) => [k, EMPTY_NORMAL])) as Record<MeasureKey, Normal>);

/** Cada medida de la issue frente a lo normal de su tipo; el contexto, también en rojo con una sesión con contexto alto. */
export const compareUnit = (
  u: WorkUnit,
  normals: TypeNormals,
  now: Date,
  t: ReadingThresholds,
): Record<MeasureKey, Measured> => {
  const values = measuresOf(u, now);
  const normal = normalsFor(normals, u.type);
  const out = Object.fromEntries(
    MEASURES.map((k) => [k, measure(values[k], normal[k], DIRECTION[k], t.outlierFactor)]),
  ) as Record<MeasureKey, Measured>;
  if (u.highContextSessions > 0) out.peakContextPct = { ...out.peakContextPct, red: true };
  return out;
};

/** Horas en Redmine frente a la estimación (11 § 3, D181): en rojo por encima de 2× la estimación. */
export const redmineOverEstimate = (u: WorkUnit, t: ReadingThresholds): boolean =>
  u.redmineHours !== null &&
  u.estimatedHours !== null &&
  u.estimatedHours > 0 &&
  u.redmineHours > t.outlierFactor * u.estimatedHours;
