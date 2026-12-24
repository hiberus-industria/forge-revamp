// Cierre de mes (06 § Cierre de periodo, D21, D50, D55, D192–D195): guardas de cerrar y reabrir y
// cálculo de los «Ajustes de meses anteriores». Puro: sin I/O.
import {
  addDecimal,
  comparePeriods,
  DECIMAL_ZERO,
  type Decimal,
  err,
  isPeriodBeforeLaunch,
  isZero,
  ok,
  type Period,
  previousPeriod,
  type Result,
} from "../../../shared/kernel/index.ts";

/** Dimensiones de una fila de snapshot (07 § valuation): la misma clave para mes y ajustes. */
export interface SnapshotKey {
  readonly personId: string;
  readonly clientId: string | null;
  readonly projectId: string | null;
  readonly chargeCodeId: string | null;
  readonly workItemId: string | null;
  readonly subscriptionId: string;
  readonly modelId: string | null;
  readonly toolKind: string;
}

export interface SnapshotAmounts {
  readonly units: Decimal;
  readonly costUsd: Decimal;
  readonly costEur: Decimal;
  /** Nulo si ningún uso de la fila tiene tarifa API. */
  readonly apiCostEur: Decimal | null;
  readonly events: number;
  readonly unpricedEvents: number;
}

export type SnapshotRow = SnapshotKey & SnapshotAmounts;

const keyOf = (k: SnapshotKey): string =>
  [
    k.personId,
    k.clientId,
    k.projectId,
    k.chargeCodeId,
    k.workItemId,
    k.subscriptionId,
    k.modelId,
    k.toolKind,
  ].join("|");

const negate = (d: Decimal): Decimal => ({ value: -d.value, scale: d.scale });

const addNullable = (a: Decimal | null, b: Decimal | null): Decimal | null =>
  a === null ? b : b === null ? a : addDecimal(a, b);

const plus = (a: SnapshotAmounts, b: SnapshotAmounts): SnapshotAmounts => ({
  units: addDecimal(a.units, b.units),
  costUsd: addDecimal(a.costUsd, b.costUsd),
  costEur: addDecimal(a.costEur, b.costEur),
  apiCostEur: addNullable(a.apiCostEur, b.apiCostEur),
  events: a.events + b.events,
  unpricedEvents: a.unpricedEvents + b.unpricedEvents,
});

const minus = (r: SnapshotAmounts): SnapshotAmounts => ({
  units: negate(r.units),
  costUsd: negate(r.costUsd),
  costEur: negate(r.costEur),
  apiCostEur: r.apiCostEur === null ? null : negate(r.apiCostEur),
  events: -r.events,
  unpricedEvents: -r.unpricedEvents,
});

const isEmpty = (r: SnapshotAmounts): boolean =>
  isZero(r.units) &&
  isZero(r.costUsd) &&
  isZero(r.costEur) &&
  (r.apiCostEur === null || isZero(r.apiCostEur)) &&
  r.events === 0 &&
  r.unpricedEvents === 0;

/**
 * D194: ajuste de un mes cerrado = lo vivo − su snapshot − los ajustes ya publicados, por las
 * dimensiones del snapshot. Solo devuelve las filas que no se anulan.
 */
export const adjustmentRows = (
  live: readonly SnapshotRow[],
  snapshot: readonly SnapshotRow[],
  published: readonly SnapshotRow[],
): SnapshotRow[] => {
  const acc = new Map<string, SnapshotRow>();
  const add = (row: SnapshotRow, sign: 1 | -1) => {
    const k = keyOf(row);
    const amounts = sign === 1 ? row : minus(row);
    const prev = acc.get(k);
    acc.set(k, prev ? { ...prev, ...plus(prev, amounts) } : { ...row, ...amounts });
  };
  for (const r of live) add(r, 1);
  for (const r of snapshot) add(r, -1);
  for (const r of published) add(r, -1);
  return [...acc.values()].filter((r) => !isEmpty(r));
};

export const ZERO_AMOUNTS: SnapshotAmounts = {
  units: DECIMAL_ZERO,
  costUsd: DECIMAL_ZERO,
  costEur: DECIMAL_ZERO,
  apiCostEur: null,
  events: 0,
  unpricedEvents: 0,
};

/** Suma de importes de varias filas. */
export const totalOf = (rows: readonly SnapshotAmounts[]): SnapshotAmounts =>
  rows.reduce<SnapshotAmounts>((a, r) => plus(a, r), ZERO_AMOUNTS);

export type CloseError =
  | { readonly kind: "not_finished" }
  | { readonly kind: "before_launch"; readonly first: Period }
  | { readonly kind: "already_closed" }
  | { readonly kind: "previous_open"; readonly previous: Period }
  | { readonly kind: "blocked"; readonly undecidedModels: number; readonly unvalued: number };

export type ReopenError =
  | { readonly kind: "not_closed" }
  | { readonly kind: "before_launch" }
  | { readonly kind: "not_last_closed"; readonly last: Period | null }
  | { readonly kind: "reason_required" };

export interface CloseContext {
  /** Mes de hoy en Madrid. */
  readonly current: Period;
  /** Primer mes que se cierra (D192); nulo si no hay usos ni lanzamiento: nada que cerrar. */
  readonly first: Period | null;
  readonly closed: ReadonlySet<Period>;
}

/** D192: mes terminado, desde el lanzamiento, no cerrado y con el anterior cerrado. */
export const canClose = (period: Period, ctx: CloseContext): Result<void, CloseError> => {
  if (comparePeriods(period, ctx.current) >= 0) return err({ kind: "not_finished" });
  if (!ctx.first || comparePeriods(period, ctx.first) < 0) {
    return err({ kind: "before_launch", first: ctx.first ?? ctx.current });
  }
  if (ctx.closed.has(period)) return err({ kind: "already_closed" });
  const previous = previousPeriod(period);
  if (comparePeriods(previous, ctx.first) >= 0 && !ctx.closed.has(previous)) {
    return err({ kind: "previous_open", previous });
  }
  return ok(undefined);
};

/** Último mes cerrado (el único que se reabre, D192). */
export const lastClosed = (closed: ReadonlySet<Period>): Period | null =>
  [...closed].sort(comparePeriods).at(-1) ?? null;

/**
 * D192: solo el último mes cerrado, y con motivo. Uno anterior al lanzamiento, nunca: sin sus usos no
 * se podría volver a cerrar (D214).
 */
export const canReopen = (
  period: Period,
  closed: ReadonlySet<Period>,
  reason: string,
  launch: Period | null,
): Result<string, ReopenError> => {
  if (!closed.has(period)) return err({ kind: "not_closed" });
  if (isPeriodBeforeLaunch(period, launch)) return err({ kind: "before_launch" });
  const last = lastClosed(closed);
  if (last !== period) return err({ kind: "not_last_closed", last });
  const trimmed = reason.trim();
  if (trimmed === "") return err({ kind: "reason_required" });
  return ok(trimmed);
};

/**
 * Primer mes que se cierra (D192): el del lanzamiento o, sin él, el primero con usos. Nulo si no
 * hay ninguno de los dos.
 */
export const firstClosable = (launch: Period | null, oldestUse: Period | null): Period | null =>
  launch ?? oldestUse;
