import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import {
  DECIMAL_ZERO,
  type Decimal,
  type Id,
  parseDecimal,
} from "../../../../shared/kernel/index.ts";
import type { TeamRepository } from "../../application/ports.ts";
import type { TeamChangeRequest, TeamSession, TeamUse } from "../../domain/team.ts";

const amount = (text: string | null): Decimal => {
  if (text === null) return DECIMAL_ZERO;
  const value = parseDecimal(text);
  if (!value) throw new Error(`Importe no válido en reporting: ${text}`);
  return value;
};

const uuids = (ids: readonly string[]): SQL =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/**
 * Lecturas de Equipo (P3.2b) sobre `mv_call_stats` y `mv_session_stats`, más las PRs del catálogo.
 * Solo lee (03). El CI en rojo sigue la misma regla que `mv_work_units` (D90).
 */
export const postgresTeamRepository = (db: Database): TeamRepository => ({
  async uses(ids) {
    if (ids.length === 0) return [];
    const { rows } = await db.execute<{
      work_item_id: string;
      person_id: string;
      tool_kind: string;
      model_id: string | null;
      model_name: string | null;
      effort: string | null;
      cost_eur: string | null;
      calls: number;
    }>(sql`
      SELECT c.work_item_id, c.person_id, c.tool_kind, c.model_id, m.display_name AS model_name,
             c.effort, sum(c.cost_eur)::text AS cost_eur, count(*)::int AS calls
      FROM reporting.mv_call_stats c
      LEFT JOIN pricing.models m ON m.id = c.model_id
      WHERE c.work_item_id IN (${uuids(ids)})
      GROUP BY c.work_item_id, c.person_id, c.tool_kind, c.model_id, m.display_name, c.effort`);
    return rows.map(
      (r): TeamUse => ({
        workItemId: r.work_item_id,
        personId: r.person_id,
        toolKind: r.tool_kind,
        modelId: r.model_id,
        modelName: r.model_name,
        effort: r.effort,
        costEur: amount(r.cost_eur),
        calls: r.calls,
      }),
    );
  },

  async sessions(ids) {
    if (ids.length === 0) return [];
    const { rows } = await db.execute<{
      work_item_id: string;
      root_session_id: string;
      person_id: string;
      high_context: boolean;
    }>(sql`
      SELECT DISTINCT c.work_item_id, c.root_session_id, s.person_id, s.high_context
      FROM reporting.mv_call_stats c
      JOIN reporting.mv_session_stats s ON s.root_session_id = c.root_session_id
      WHERE c.work_item_id IN (${uuids(ids)})`);
    return rows.map(
      (r): TeamSession => ({
        workItemId: r.work_item_id,
        rootSessionId: r.root_session_id,
        personId: r.person_id,
        highContext: r.high_context,
      }),
    );
  },

  async changeRequests(ids) {
    if (ids.length === 0) return [];
    const { rows } = await db.execute<{
      work_item_id: string;
      change_request_id: string;
      ci_red: boolean;
      closed_unmerged: boolean;
    }>(sql`
      SELECT cw.work_item_id, cr.id AS change_request_id, cr.state = 'closed' AS closed_unmerged,
             EXISTS (SELECT 1 FROM catalog.change_request_checks k
                     WHERE k.change_request_id = cr.id
                       AND k.conclusion IN ('failure', 'timed_out')
                       AND k.completed_at <= coalesce(cr.merged_at, 'infinity'::timestamptz))
               AS ci_red
      FROM catalog.change_request_work_items cw
      JOIN catalog.change_requests cr ON cr.id = cw.change_request_id
      WHERE cw.work_item_id IN (${uuids(ids)})`);
    return rows.map(
      (r): TeamChangeRequest => ({
        workItemId: r.work_item_id,
        changeRequestId: r.change_request_id,
        ciRed: r.ci_red,
        closedUnmerged: r.closed_unmerged,
      }),
    );
  },

  async clientNames(ids) {
    if (ids.length === 0) return new Map();
    const { rows } = await db.execute<{ id: string; name: string }>(sql`
      SELECT id, name FROM catalog.clients WHERE id IN (${uuids(ids)})`);
    return new Map(rows.map((r) => [r.id, r.name]));
  },

  async personsWithUse(window, { clientId, toolKind }) {
    // El cliente es el de la tarea a la que va cada uso, como en Proyectos.
    const ofClient = sql`AND EXISTS (
      SELECT 1 FROM attribution.attributions a
      JOIN catalog.charge_codes cc ON cc.id = a.charge_code_id
      JOIN catalog.projects p ON p.id = cc.project_id
      WHERE a.usage_event_id = c.usage_event_id AND p.client_id = ${clientId}::uuid)`;
    const { rows } = await db.execute<{ person_id: string }>(sql`
      SELECT DISTINCT c.person_id
      FROM reporting.mv_call_stats c
      WHERE c.occurred_at >= ${window.startsAt.toISOString()}::timestamptz
        AND c.occurred_at < ${window.endsAt.toISOString()}::timestamptz
        ${toolKind === null ? sql`` : sql`AND c.tool_kind = ${toolKind}`}
        ${clientId === null ? sql`` : ofClient}`);
    return rows.map((r) => r.person_id as Id<"Person">);
  },
});
