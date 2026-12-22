// Lecturas de Proyectos (D200): un mes cerrado sale de la última versión de su snapshot, sin los
// ajustes que publicó (como el informe de cliente, D197); uno abierto, de `mv_daily_person_project` y
// de las horas vivas de Redmine. Solo SQL sobre otros esquemas, sin importar sus módulos.
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import { type Day, type Decimal, parseDecimal } from "../../../../shared/kernel/index.ts";
import type { ProjectsRepository } from "../../application/projects.ts";
import type { PeriodRange } from "../../domain/projects.ts";

const dec = (v: string): Decimal => {
  const d = parseDecimal(v);
  if (!d) throw new Error(`Importe no válido en Proyectos: ${v}`);
  return d;
};
const decOrNull = (v: string | null): Decimal | null => (v === null ? null : dec(v));
const uuids = (ids: readonly string[]): string => `{${ids.join(",")}}`;

const between = (column: SQL, range: PeriodRange): SQL =>
  sql`${column} BETWEEN ${range.from} AND ${range.to}`;
/** Meses cerrados con la versión de su snapshot. */
const CLOSED = sql`(SELECT period, snapshot_version FROM periods.periods WHERE status = 'closed')`;

export const postgresProjectsRepository = (db: Database): ProjectsRepository => {
  const names = async (query: SQL): Promise<Map<string, string>> => {
    const { rows } = await db.execute<{ id: string; name: string }>(query);
    return new Map(rows.map((r) => [r.id, r.name]));
  };

  return {
    async costs(range) {
      const { rows } = await db.execute<{
        client_id: string | null;
        project_id: string | null;
        charge_code_id: string | null;
        work_item_id: string | null;
        person_id: string;
        tool_kind: string;
        cost_eur: string;
        api_cost_eur: string | null;
        events: number;
      }>(sql`
        WITH closed AS ${CLOSED}
        SELECT client_id, project_id, charge_code_id, work_item_id, person_id, tool_kind,
          sum(cost_eur)::text AS cost_eur, sum(api_cost_eur)::text AS api_cost_eur,
          sum(events)::int AS events
        FROM (
          SELECT s.client_id, s.project_id, s.charge_code_id, s.work_item_id, s.person_id,
            s.tool_kind, s.cost_eur, s.api_cost_eur, s.events
          FROM valuation.period_snapshots s
          JOIN closed c ON c.period = s.period AND c.snapshot_version = s.snapshot_version
          WHERE s.adjusts_period IS NULL AND ${between(sql`s.period`, range)}
          UNION ALL
          SELECT p.client_id, m.project_id, m.charge_code_id, m.work_item_id, m.person_id,
            m.tool_kind, m.cost_eur, m.api_cost_eur, m.events
          FROM reporting.mv_daily_person_project m
          LEFT JOIN catalog.projects p ON p.id = m.project_id
          WHERE ${between(sql`m.period`, range)} AND m.period NOT IN (SELECT period FROM closed)
        ) x
        GROUP BY client_id, project_id, charge_code_id, work_item_id, person_id, tool_kind`);
      return rows.map((r) => ({
        clientId: r.client_id,
        projectId: r.project_id,
        chargeCodeId: r.charge_code_id,
        workItemId: r.work_item_id,
        personId: r.person_id,
        toolKind: r.tool_kind,
        costEur: dec(r.cost_eur),
        apiCostEur: decOrNull(r.api_cost_eur),
        events: r.events,
      }));
    },

    async hours(range) {
      const { rows } = await db.execute<{
        client_id: string;
        project_id: string;
        charge_code_id: string | null;
        hours: string;
      }>(sql`
        WITH closed AS ${CLOSED}
        SELECT client_id, project_id, charge_code_id, sum(hours)::text AS hours
        FROM (
          SELECT h.client_id, h.project_id, h.charge_code_id, h.hours
          FROM valuation.period_snapshot_hours h
          JOIN closed c ON c.period = h.period AND c.snapshot_version = h.snapshot_version
          WHERE ${between(sql`h.period`, range)}
          UNION ALL
          SELECT p.client_id, e.project_id, e.charge_code_id, e.hours
          FROM catalog.project_time_entries e
          JOIN catalog.projects p ON p.id = e.project_id
          WHERE e.deleted_at IS NULL AND ${between(sql`to_char(e.day, 'YYYY-MM')`, range)}
            AND to_char(e.day, 'YYYY-MM') NOT IN (SELECT period FROM closed)
        ) x
        GROUP BY client_id, project_id, charge_code_id`);
      return rows.map((r) => ({
        clientId: r.client_id,
        projectId: r.project_id,
        chargeCodeId: r.charge_code_id,
        hours: dec(r.hours),
      }));
    },

    async days(range) {
      const { rows } = await db.execute<{
        project_id: string;
        day: string;
        cost_eur: string;
        api_cost_eur: string | null;
      }>(sql`
        SELECT project_id, day::text AS day, sum(cost_eur)::text AS cost_eur,
          sum(api_cost_eur)::text AS api_cost_eur
        FROM reporting.mv_daily_person_project
        WHERE project_id IS NOT NULL AND ${between(sql`period`, range)}
        GROUP BY project_id, day`);
      return rows.map((r) => ({
        projectId: r.project_id,
        day: r.day as Day,
        costEur: dec(r.cost_eur),
        apiCostEur: decOrNull(r.api_cost_eur),
      }));
    },

    async names(ids) {
      const [clients, projects, chargeCodes, workItems, persons] = await Promise.all([
        names(
          sql`SELECT id, name FROM catalog.clients WHERE id = ANY(${uuids(ids.clients)}::uuid[])`,
        ),
        names(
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
        names(
          sql`SELECT id, name FROM identity.persons WHERE id = ANY(${uuids(ids.persons)}::uuid[])`,
        ),
      ]);
      return {
        clients,
        projects,
        persons,
        chargeCodes: new Map(chargeCodes.rows.map((r) => [r.id, { name: r.name, ref: r.ref }])),
        workItems: new Map(
          workItems.rows.map((r) => [
            r.id,
            { repository: r.repository, number: r.number, title: r.title },
          ]),
        ),
      };
    },
  };
};
