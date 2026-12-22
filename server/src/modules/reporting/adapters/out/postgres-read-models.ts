import { sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import type { ReadModels } from "../../application/refresh.ts";

/**
 * Las vistas en orden de dependencia: sesiones e issues se calculan sobre las llamadas; el agregado
 * diario de Proyectos, sobre `v_event_costs`.
 */
const VIEWS = [
  "reporting.mv_call_stats",
  "reporting.mv_session_stats",
  "reporting.mv_work_units",
  "reporting.mv_daily_person_project",
] as const;

export const postgresReadModels = (db: Database): ReadModels => ({
  async fingerprint() {
    const { rows } = await db.execute<{ fingerprint: string }>(sql`
      SELECT md5(concat_ws('|',
        (SELECT concat(count(*), ':', max(change_xid)) FROM usage.usage_events),
        (SELECT concat(count(*), ':', max(resolved_at), ':', sum(version)) FROM attribution.attributions),
        (SELECT concat(count(*), ':', max(valued_at), ':', sum(version)) FROM valuation.valuations),
        (SELECT concat(count(*), ':', max(updated_at)) FROM catalog.work_items),
        (SELECT concat(count(*), ':', max(updated_at)) FROM catalog.change_requests),
        (SELECT count(*) FROM catalog.change_request_reviews),
        (SELECT count(*) FROM catalog.change_request_checks),
        (SELECT count(*) FROM catalog.change_request_work_items),
        (SELECT count(*) FROM catalog.work_item_events),
        (SELECT count(*) FROM catalog.branches),
        (SELECT concat(count(*), ':', max(synced_at)) FROM catalog.charge_codes),
        (SELECT concat(count(*), ':', max(synced_at)) FROM catalog.project_time_entries),
        (SELECT concat(count(*), ':', max(updated_at)) FROM timesheets.timesheet_lines),
        (SELECT count(*) FROM pricing.fx_rates),
        (SELECT md5(string_agg(id || ':' || coalesce(context_window::text, ''), ',' ORDER BY id))
         FROM pricing.models)
      )) AS fingerprint`);
    return rows[0]?.fingerprint ?? "";
  },

  async refresh() {
    for (const view of VIEWS) {
      await db.execute(sql.raw(`REFRESH MATERIALIZED VIEW CONCURRENTLY ${view}`));
    }
    return VIEWS.length;
  },
});
