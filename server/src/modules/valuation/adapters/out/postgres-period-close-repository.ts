// Lecturas y escrituras del cierre de mes (D193–D195). Lee de otros esquemas solo por SQL
// (`reporting.v_event_costs`, usos, imputación, catálogo, identidad), sin importar sus módulos.
import { type SQL, sql } from "drizzle-orm";
import type { Database, Transaction } from "../../../../shared/db/client.ts";
import {
  type Day,
  type Decimal,
  type Period,
  parseDecimal,
  plainDecimal,
} from "../../../../shared/kernel/index.ts";
import type {
  CloseBlockers,
  PeriodCloseRepository,
  PersonDays,
  SubscriptionInfo,
  UndecidedModel,
} from "../../application/period-close.ts";
import type { SnapshotRow } from "../../domain/period-close.ts";
import { periodSnapshotHours, periodSnapshots } from "./schema.ts";

type Executor = Database | Transaction;

interface RawRow extends Record<string, unknown> {
  person_id: string;
  client_id: string | null;
  project_id: string | null;
  charge_code_id: string | null;
  work_item_id: string | null;
  subscription_id: string;
  model_id: string | null;
  tool_kind: string;
  units: string;
  cost_usd: string;
  cost_eur: string;
  api_cost_eur: string | null;
  events: number;
  unpriced_events: number;
}

const dec = (v: string): Decimal => {
  const d = parseDecimal(v);
  if (!d) throw new Error(`Importe no válido en el snapshot: ${v}`);
  return d;
};

const toRow = (r: RawRow): SnapshotRow => ({
  personId: r.person_id,
  clientId: r.client_id,
  projectId: r.project_id,
  chargeCodeId: r.charge_code_id,
  workItemId: r.work_item_id,
  subscriptionId: r.subscription_id,
  modelId: r.model_id,
  toolKind: r.tool_kind,
  units: dec(r.units),
  costUsd: dec(r.cost_usd),
  costEur: dec(r.cost_eur),
  apiCostEur: r.api_cost_eur === null ? null : dec(r.api_cost_eur),
  events: r.events,
  unpricedEvents: r.unpriced_events,
});

const DIMS = sql.raw(
  "person_id, client_id, project_id, charge_code_id, work_item_id, subscription_id, model_id, tool_kind",
);

/** Lo vivo de un mes, con las dimensiones del snapshot (07 § valuation). */
const liveQuery = (period: Period): SQL => sql`
  SELECT ${DIMS},
    sum(units)::text AS units,
    sum(cost_usd)::text AS cost_usd,
    sum(cost_eur)::text AS cost_eur,
    sum(api_cost_eur)::text AS api_cost_eur,
    count(*)::int AS events,
    (count(*) FILTER (WHERE units_method = 'unpriced'))::int AS unpriced_events
  FROM reporting.v_event_costs
  WHERE period = ${period}
  GROUP BY ${DIMS}`;

/** Filas guardadas de un snapshot (`adjusts` nulo: las del mes; si no, sus ajustes de ese mes). */
const storedQuery = (where: SQL): SQL => sql`
  SELECT ${DIMS}, units::text AS units, cost_usd::text AS cost_usd, cost_eur::text AS cost_eur,
    api_cost_eur::text AS api_cost_eur, events, unpriced_events
  FROM valuation.period_snapshots s
  WHERE ${where}`;

const rows = async (ex: Executor, query: SQL): Promise<SnapshotRow[]> =>
  (await ex.execute<RawRow>(query)).rows.map(toRow);

export const postgresPeriodCloseRepository = (db: Database): PeriodCloseRepository => ({
  transaction: (fn) => db.transaction(fn),

  async oldestUsePeriod() {
    const { rows: r } = await db.execute<{ p: string | null }>(
      sql`SELECT min(period) AS p FROM usage.usage_events`,
    );
    return (r[0]?.p ?? null) as Period | null;
  },

  async periodsWithUses() {
    const { rows: r } = await db.execute<{ p: string }>(
      sql`SELECT DISTINCT period AS p FROM usage.usage_events ORDER BY 1`,
    );
    return r.map((x) => x.p as Period);
  },

  async blockers(period, ex = db): Promise<CloseBlockers> {
    const { rows: r } = await ex.execute<{ unvalued: number; undecided: number }>(sql`
      SELECT count(*)::int AS unvalued,
        (count(DISTINCT pv.model_alias_id) FILTER (WHERE pv.reason = 'model_pending'))::int AS undecided
      FROM valuation.pending_valuations pv
      JOIN usage.usage_events e ON e.id = pv.usage_event_id
      WHERE e.period = ${period}`);
    return { unvalued: r[0]?.unvalued ?? 0, undecidedModels: r[0]?.undecided ?? 0 };
  },

  async undecidedModels(period): Promise<UndecidedModel[]> {
    const { rows: r } = await db.execute<{
      id: string;
      raw: string;
      tool_kind: string | null;
      uses: number;
    }>(sql`
      SELECT a.id, a.raw, a.tool_kind, count(*)::int AS uses
      FROM valuation.pending_valuations pv
      JOIN usage.usage_events e ON e.id = pv.usage_event_id
      JOIN pricing.model_aliases a ON a.id = pv.model_alias_id
      WHERE e.period = ${period} AND pv.reason = 'model_pending'
      GROUP BY a.id, a.raw, a.tool_kind
      ORDER BY uses DESC, a.raw`);
    return r.map((x) => ({ aliasId: x.id, raw: x.raw, toolKind: x.tool_kind, uses: x.uses }));
  },

  async unvaluedByReason(period) {
    const { rows: r } = await db.execute<{ reason: string; n: number }>(sql`
      SELECT pv.reason, count(*)::int AS n
      FROM valuation.pending_valuations pv
      JOIN usage.usage_events e ON e.id = pv.usage_event_id
      WHERE e.period = ${period}
      GROUP BY pv.reason`);
    return Object.fromEntries(r.map((x) => [x.reason, x.n]));
  },

  async personDays(period): Promise<PersonDays[]> {
    const { rows: r } = await db.execute<{
      person_id: string;
      name: string | null;
      day: string;
      confirmed: boolean;
    }>(sql`
      WITH days AS (
        SELECT DISTINCT person_id, (occurred_at AT TIME ZONE 'Europe/Madrid')::date AS day
        FROM usage.usage_events
        WHERE period = ${period}
      )
      SELECT d.person_id, p.name, d.day::text AS day, (cd.day IS NOT NULL) AS confirmed
      FROM days d
      LEFT JOIN identity.persons p ON p.id = d.person_id
      LEFT JOIN attribution.confirmed_days cd ON cd.person_id = d.person_id AND cd.day = d.day
      ORDER BY p.name, d.person_id, d.day`);
    const out = new Map<string, { name: string; confirmed: Day[]; unconfirmed: Day[] }>();
    for (const x of r) {
      const entry = out.get(x.person_id) ?? { name: x.name ?? "", confirmed: [], unconfirmed: [] };
      (x.confirmed ? entry.confirmed : entry.unconfirmed).push(x.day as Day);
      out.set(x.person_id, entry);
    }
    return [...out].map(([personId, e]) => ({ personId, ...e }));
  },

  liveRows: (period, ex = db) => rows(ex, liveQuery(period)),

  snapshotRows: (period, version, ex = db) =>
    rows(
      ex,
      storedQuery(
        sql`s.period = ${period} AND s.snapshot_version = ${version} AND s.adjusts_period IS NULL`,
      ),
    ),

  async adjustmentsByPeriod(period, version, ex = db) {
    const { rows: r } = await ex.execute<RawRow & { adjusts_period: string }>(sql`
      SELECT adjusts_period, ${DIMS}, units::text AS units, cost_usd::text AS cost_usd,
        cost_eur::text AS cost_eur, api_cost_eur::text AS api_cost_eur, events, unpriced_events
      FROM valuation.period_snapshots
      WHERE period = ${period} AND snapshot_version = ${version} AND adjusts_period IS NOT NULL`);
    return r.map((x) => ({ adjusts: x.adjusts_period as Period, row: toRow(x) }));
  },

  published: (adjusted, excluding, ex = db) =>
    rows(
      ex,
      sql`
      SELECT ${sql.raw(
        "s.person_id, s.client_id, s.project_id, s.charge_code_id, s.work_item_id, s.subscription_id, s.model_id, s.tool_kind",
      )},
        s.units::text AS units, s.cost_usd::text AS cost_usd, s.cost_eur::text AS cost_eur,
        s.api_cost_eur::text AS api_cost_eur, s.events, s.unpriced_events
      FROM valuation.period_snapshots s
      JOIN periods.periods p ON p.period = s.period AND p.snapshot_version = s.snapshot_version
      WHERE s.adjusts_period = ${adjusted} AND s.period <> ${excluding}`,
    ),

  async insertRows(tx, period, version, adjusts, list) {
    for (let i = 0; i < list.length; i += 500) {
      await tx.insert(periodSnapshots).values(
        list.slice(i, i + 500).map((r) => ({
          period,
          snapshotVersion: version,
          adjustsPeriod: adjusts,
          personId: r.personId,
          clientId: r.clientId,
          projectId: r.projectId,
          chargeCodeId: r.chargeCodeId,
          workItemId: r.workItemId,
          subscriptionId: r.subscriptionId,
          modelId: r.modelId,
          toolKind: r.toolKind,
          units: plainDecimal(r.units),
          costUsd: plainDecimal(r.costUsd),
          costEur: plainDecimal(r.costEur),
          apiCostEur: r.apiCostEur === null ? null : plainDecimal(r.apiCostEur),
          events: r.events,
          unpricedEvents: r.unpricedEvents,
        })),
      );
    }
  },

  async freezeHours(tx, period, version) {
    await tx.execute(sql`
      INSERT INTO ${periodSnapshotHours}
        (period, snapshot_version, client_id, project_id, charge_code_id, hours)
      SELECT ${period}, ${version}, p.client_id, e.project_id, e.charge_code_id, sum(e.hours)
      FROM catalog.project_time_entries e
      JOIN catalog.projects p ON p.id = e.project_id
      WHERE e.deleted_at IS NULL AND to_char(e.day, 'YYYY-MM') = ${period}
      GROUP BY p.client_id, e.project_id, e.charge_code_id`);
  },

  async subscriptions(ids): Promise<SubscriptionInfo[]> {
    if (ids.length === 0) return [];
    const { rows: r } = await db.execute<{
      id: string;
      code: string;
      name: string;
      unit: string;
    }>(sql`SELECT id, code, name, unit FROM pricing.subscriptions
           WHERE id = ANY(${`{${ids.join(",")}}`}::uuid[]) ORDER BY name`);
    return r.map((s) => ({
      subscriptionId: s.id,
      code: s.code,
      name: s.name,
      unit: s.unit as SubscriptionInfo["unit"],
    }));
  },

  async personNames(ids) {
    if (ids.length === 0) return new Map();
    const { rows: r } = await db.execute<{ id: string; name: string }>(sql`
      SELECT id, name FROM identity.persons WHERE id = ANY(${`{${ids.join(",")}}`}::uuid[])`);
    return new Map(r.map((x) => [x.id, x.name]));
  },
});
