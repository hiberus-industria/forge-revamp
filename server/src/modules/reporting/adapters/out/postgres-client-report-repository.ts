// Lecturas del informe de cliente (D49, D195): un mes cerrado sale de sus snapshots; uno abierto,
// de lo vivo (borrador). Solo SQL sobre otros esquemas, sin importar sus módulos.
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import { type Decimal, type Period, parseDecimal } from "../../../../shared/kernel/index.ts";
import type { ClientReportRepository, ReportPeriodState } from "../../application/client-report.ts";
import type {
  PullRequestRef,
  ReportAdjustmentRow,
  ReportCostRow,
  ReportHoursRow,
  ReportNames,
} from "../../domain/client-report.ts";

const dec = (v: string): Decimal => {
  const d = parseDecimal(v);
  if (!d) throw new Error(`Importe no válido en el informe: ${v}`);
  return d;
};
const decOrNull = (v: string | null): Decimal | null => (v === null ? null : dec(v));
const uuids = (ids: Iterable<string>): string => `{${[...new Set(ids)].join(",")}}`;

interface CostRaw extends Record<string, unknown> {
  project_id: string;
  charge_code_id: string | null;
  work_item_id: string | null;
  model_id: string | null;
  cost_eur: string;
  api_cost_eur: string | null;
  events: number;
  unpriced_events: number;
}

const toCost = (r: CostRaw): ReportCostRow => ({
  projectId: r.project_id,
  chargeCodeId: r.charge_code_id,
  workItemId: r.work_item_id,
  modelId: r.model_id,
  costEur: dec(r.cost_eur),
  apiCostEur: decOrNull(r.api_cost_eur),
  events: r.events,
  unpricedEvents: r.unpriced_events,
});

/**
 * Lo que paga cada persona no va en el informe (D213): ni coste, ni tarifa API, ni usos. El snapshot
 * sí lo guarda, para Proyectos.
 */
const PAID_BY_COMPANY = sql`subscription_id IN (
  SELECT id FROM pricing.subscriptions WHERE paid_by_company)`;

export const postgresClientReportRepository = (db: Database): ClientReportRepository => {
  const costs = async (from: SQL): Promise<ReportCostRow[]> =>
    (
      await db.execute<CostRaw>(sql`
        SELECT project_id, charge_code_id, work_item_id, model_id,
          sum(cost_eur)::text AS cost_eur, sum(api_cost_eur)::text AS api_cost_eur,
          sum(events)::int AS events, sum(unpriced_events)::int AS unpriced_events
        FROM (${from}) x
        GROUP BY project_id, charge_code_id, work_item_id, model_id`)
    ).rows.map(toCost);

  return {
    async clientName(clientId) {
      const { rows } = await db.execute<{ name: string }>(
        sql`SELECT name FROM catalog.clients WHERE id = ${clientId}`,
      );
      return rows[0]?.name ?? null;
    },

    async periodState(period): Promise<ReportPeriodState> {
      const { rows } = await db.execute<{ status: string; v: number; closed_at: Date | null }>(sql`
        SELECT status, snapshot_version AS v, closed_at FROM periods.periods WHERE period = ${period}`);
      const r = rows[0];
      return r?.status === "closed"
        ? { status: "closed", version: r.v, closedAt: r.closed_at ? new Date(r.closed_at) : null }
        : { status: "open" };
    },

    snapshotCosts: (clientId, period, version) =>
      costs(sql`
        SELECT project_id, charge_code_id, work_item_id, model_id, cost_eur, api_cost_eur, events,
          unpriced_events
        FROM valuation.period_snapshots
        WHERE period = ${period} AND snapshot_version = ${version} AND adjusts_period IS NULL
          AND client_id = ${clientId} AND ${PAID_BY_COMPANY}`),

    liveCosts: (clientId, period) =>
      costs(sql`
        SELECT project_id, charge_code_id, work_item_id, model_id, cost_eur, api_cost_eur,
          1 AS events, (CASE WHEN units_method = 'unpriced' THEN 1 ELSE 0 END) AS unpriced_events
        FROM reporting.v_event_costs
        WHERE period = ${period} AND client_id = ${clientId} AND ${PAID_BY_COMPANY}`),

    async snapshotAdjustments(clientId, period, version): Promise<ReportAdjustmentRow[]> {
      const { rows } = await db.execute<{
        adjusts_period: string;
        project_id: string;
        cost_eur: string;
        api_cost_eur: string | null;
      }>(sql`
        SELECT adjusts_period, project_id, sum(cost_eur)::text AS cost_eur,
          sum(api_cost_eur)::text AS api_cost_eur
        FROM valuation.period_snapshots
        WHERE period = ${period} AND snapshot_version = ${version}
          AND adjusts_period IS NOT NULL AND client_id = ${clientId} AND project_id IS NOT NULL
          AND ${PAID_BY_COMPANY}
        GROUP BY adjusts_period, project_id
        ORDER BY adjusts_period`);
      return rows.map((r) => ({
        adjustsPeriod: r.adjusts_period as Period,
        projectId: r.project_id,
        costEur: dec(r.cost_eur),
        apiCostEur: decOrNull(r.api_cost_eur),
      }));
    },

    async snapshotHours(clientId, period, version): Promise<ReportHoursRow[]> {
      const { rows } = await db.execute<{
        project_id: string;
        charge_code_id: string | null;
        hours: string;
      }>(sql`
        SELECT project_id, charge_code_id, hours::text AS hours
        FROM valuation.period_snapshot_hours
        WHERE period = ${period} AND snapshot_version = ${version} AND client_id = ${clientId}`);
      return rows.map((r) => ({
        projectId: r.project_id,
        chargeCodeId: r.charge_code_id,
        hours: dec(r.hours),
      }));
    },

    async liveHours(clientId, period): Promise<ReportHoursRow[]> {
      const { rows } = await db.execute<{
        project_id: string;
        charge_code_id: string | null;
        hours: string;
      }>(sql`
        SELECT e.project_id, e.charge_code_id, sum(e.hours)::text AS hours
        FROM catalog.project_time_entries e
        JOIN catalog.projects p ON p.id = e.project_id
        WHERE e.deleted_at IS NULL AND p.client_id = ${clientId}
          AND to_char(e.day, 'YYYY-MM') = ${period}
        GROUP BY e.project_id, e.charge_code_id`);
      return rows.map((r) => ({
        projectId: r.project_id,
        chargeCodeId: r.charge_code_id,
        hours: dec(r.hours),
      }));
    },

    async names(ids): Promise<ReportNames> {
      const [projects, chargeCodes, workItems, pullRequests, models] = await Promise.all([
        db.execute<{ id: string; name: string }>(
          sql`SELECT id, name FROM catalog.projects WHERE id = ANY(${uuids(ids.projects)}::uuid[])`,
        ),
        db.execute<{ id: string; name: string; ref: string | null }>(sql`
          SELECT cc.id, cc.name, r.external_id AS ref
          FROM catalog.charge_codes cc
          LEFT JOIN catalog.external_refs r ON r.entity_type = 'charge_code' AND r.entity_id = cc.id
            AND r.system = 'redmine' AND r.kind = 'issue'
          WHERE cc.id = ANY(${uuids(ids.chargeCodes)}::uuid[])`),
        db.execute<{ id: string; repository: string; number: number; title: string }>(sql`
          SELECT w.id, r.canonical AS repository, w.number, w.title
          FROM catalog.work_items w
          JOIN catalog.repositories r ON r.id = w.repository_id
          WHERE w.id = ANY(${uuids(ids.workItems)}::uuid[])`),
        db.execute<{
          work_item_id: string;
          number: number;
          title: string;
          state: string;
          repository: string;
        }>(sql`
          SELECT l.work_item_id, c.number, c.title, c.state, r.canonical AS repository
          FROM catalog.change_request_work_items l
          JOIN catalog.change_requests c ON c.id = l.change_request_id
          JOIN catalog.repositories r ON r.id = c.repository_id
          WHERE l.work_item_id = ANY(${uuids(ids.workItems)}::uuid[])
          ORDER BY c.number`),
        ids.models.length === 0
          ? { rows: [] as { id: string; name: string }[] }
          : db.execute<{ id: string; name: string }>(sql`
              SELECT id, display_name AS name FROM pricing.models
              WHERE id IN (${sql.join(
                [...new Set(ids.models)].map((m) => sql`${m}`),
                sql`, `,
              )})`),
      ]);
      const prs = new Map<string, PullRequestRef[]>();
      for (const r of pullRequests.rows) {
        prs.set(r.work_item_id, [
          ...(prs.get(r.work_item_id) ?? []),
          { number: r.number, title: r.title, state: r.state, repository: r.repository },
        ]);
      }
      return {
        projects: new Map(projects.rows.map((r) => [r.id, r.name])),
        chargeCodes: new Map(chargeCodes.rows.map((r) => [r.id, { name: r.name, ref: r.ref }])),
        workItems: new Map(
          workItems.rows.map((r) => [
            r.id,
            { repository: r.repository, number: r.number, title: r.title },
          ]),
        ),
        pullRequests: prs,
        models: new Map(models.rows.map((r) => [r.id, r.name])),
      };
    },
  };
};
