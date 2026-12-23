import { sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import {
  BUSINESS_TIME_ZONE,
  type Day,
  DECIMAL_ZERO,
  type Decimal,
  parseDecimal,
} from "../../../../shared/kernel/index.ts";
import type { ReportingRepository } from "../../application/ports.ts";
import type { IssueSession } from "../../domain/week-issues.ts";

const amount = (text: string | null): Decimal => {
  if (text === null) return DECIMAL_ZERO;
  const value = parseDecimal(text);
  if (!value) throw new Error(`Importe no válido en v_event_costs: ${text}`);
  return value;
};

/**
 * Lecturas de reporting (03: lee de todos, no escribe). La suma se hace en Postgres sobre `numeric`,
 * exacta; se redondea al presentar (D142).
 */
export const postgresReportingRepository = (db: Database): ReportingRepository => ({
  async dailyCosts(personId, period) {
    const result = await db.execute<{
      day: string;
      subscription_id: string;
      name: string;
      cost_eur: string;
    }>(sql`
      SELECT (c.occurred_at AT TIME ZONE ${BUSINESS_TIME_ZONE})::date::text AS day,
             c.subscription_id, s.name, sum(c.cost_eur)::text AS cost_eur
      FROM reporting.v_event_costs c
      JOIN pricing.subscriptions s ON s.id = c.subscription_id
      WHERE c.person_id = ${personId} AND c.period = ${period}
      GROUP BY 1, 2, 3
      ORDER BY 1, 2`);
    return result.rows.map((r) => {
      const costEur = parseDecimal(r.cost_eur);
      if (!costEur) throw new Error(`Importe no válido en v_event_costs: ${r.cost_eur}`);
      return {
        day: r.day as Day,
        subscriptionId: r.subscription_id,
        subscriptionName: r.name,
        costEur,
      };
    });
  },

  async confirmedDays(personId, period) {
    const result = await db.execute<{ day: string }>(sql`
      SELECT day::text AS day FROM timesheets.daily_timesheets
      WHERE person_id = ${personId} AND status = 'confirmed'
        AND day >= ${`${period}-01`}::date AND day < (${`${period}-01`}::date + interval '1 month')`);
    return new Set(result.rows.map((r) => r.day as Day));
  },

  async weekIssues(personId, week) {
    const { rows } = await db.execute<{
      id: string;
      repository: string;
      number: number;
      title: string;
      type: string | null;
      closed_at: string | null;
      state: string;
      state_reason: string | null;
      used_in_week: boolean;
      cost_eur: string | null;
    }>(sql`
      WITH mine AS (
        SELECT c.work_item_id, c.cost_eur, c.occurred_at
        FROM reporting.v_event_costs c
        WHERE c.person_id = ${personId} AND c.work_item_id IS NOT NULL
          AND c.occurred_at < ${week.endsAt.toISOString()}::timestamptz
      ), items AS (
        SELECT work_item_id,
               bool_or(occurred_at >= ${week.startsAt.toISOString()}::timestamptz) AS used_in_week,
               sum(cost_eur)::text AS cost_eur
        FROM mine GROUP BY work_item_id
      )
      SELECT w.id, r.canonical AS repository, w.number, w.title, w.type,
             w.closed_at::text AS closed_at, w.state, w.state_reason, i.used_in_week, i.cost_eur
      FROM items i
      JOIN catalog.work_items w ON w.id = i.work_item_id
      JOIN catalog.repositories r ON r.id = w.repository_id
      WHERE w.deleted_at IS NULL
        AND (i.used_in_week OR (w.closed_at >= ${week.startsAt.toISOString()}::timestamptz
                                AND w.closed_at < ${week.endsAt.toISOString()}::timestamptz))`);
    return rows.map((r) => ({
      id: r.id,
      repository: r.repository,
      number: r.number,
      title: r.title,
      type: r.type,
      closedAt: r.closed_at ? new Date(r.closed_at) : null,
      state: r.state,
      stateReason: r.state_reason,
      usedInWeek: r.used_in_week,
      costEur: amount(r.cost_eur),
    }));
  },

  async issueSessions(personId, workItemIds, window) {
    if (workItemIds.length === 0) return new Map();
    const { rows } = await db.execute<{
      work_item_id: string;
      day: string;
      cost_eur: string;
      high_context: boolean;
    }>(sql`
      SELECT c.work_item_id,
             min((c.occurred_at AT TIME ZONE ${BUSINESS_TIME_ZONE})::date)::text AS day,
             sum(c.cost_eur)::text AS cost_eur,
             coalesce(bool_or(st.high_context), false) AS high_context
      FROM reporting.v_event_costs c
      JOIN usage.usage_events e ON e.id = c.usage_event_id
      JOIN usage.sessions s ON s.id = e.session_id
      LEFT JOIN usage.sessions root ON root.device_id = s.device_id AND root.tool_kind = s.tool_kind
                                    AND root.external_id = s.parent_external_id
      LEFT JOIN reporting.mv_session_stats st ON st.root_session_id = coalesce(root.id, s.id)
      WHERE c.person_id = ${personId}
        AND c.work_item_id IN (${sql.join(
          workItemIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
        AND c.occurred_at >= ${window.startsAt.toISOString()}::timestamptz
        AND c.occurred_at < ${window.endsAt.toISOString()}::timestamptz
      GROUP BY c.work_item_id, coalesce(root.id, s.id)
      ORDER BY 1, 2`);
    const byItem = new Map<string, IssueSession[]>();
    for (const r of rows) {
      const list = byItem.get(r.work_item_id) ?? [];
      list.push({ day: r.day as Day, costEur: amount(r.cost_eur), highContext: r.high_context });
      byItem.set(r.work_item_id, list);
    }
    return byItem;
  },

  async personName(personId) {
    const { rows } = await db.execute<{ name: string }>(sql`
      SELECT name FROM identity.persons WHERE id = ${personId}`);
    return rows[0]?.name ?? null;
  },

  async costOnDays(personId, days) {
    if (days.length === 0) return DECIMAL_ZERO;
    const { rows } = await db.execute<{ cost_eur: string | null }>(sql`
      SELECT sum(c.cost_eur)::text AS cost_eur
      FROM reporting.v_event_costs c
      WHERE c.person_id = ${personId}
        AND (c.occurred_at AT TIME ZONE ${BUSINESS_TIME_ZONE})::date IN (${sql.join(
          days.map((d) => sql`${d}::date`),
          sql`, `,
        )})`);
    return amount(rows[0]?.cost_eur ?? null);
  },
});
