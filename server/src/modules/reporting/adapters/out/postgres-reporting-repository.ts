import { sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import { BUSINESS_TIME_ZONE, type Day, parseDecimal } from "../../../../shared/kernel/index.ts";
import type { ReportingRepository } from "../../application/ports.ts";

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
});
