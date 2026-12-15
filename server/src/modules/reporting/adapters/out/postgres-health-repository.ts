import { sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import type { Id } from "../../../../shared/kernel/index.ts";
import type { ChargeCodeIssue, HealthRepository } from "../../application/ports.ts";

const MAX_FAILED_JOBS = 50;
const MAX_ERROR_LENGTH = 300;
const MAX_ISSUES = 100;

const toDate = (v: Date | string | null): Date | null => (v === null ? null : new Date(v));

/**
 * Lecturas de Salud (03: reporting lee de todos, no escribe): `sweep_runs`, la tabla de trabajos de
 * pg-boss, pendientes de valoración e imputación, el campo «Redmine» de las issues, el catálogo de
 * precios y los webhooks recibidos.
 */
export const postgresHealthRepository = (db: Database): HealthRepository => ({
  async sweepRuns() {
    const result = await db.execute<{
      job: string;
      last_started_at: Date | string;
      last_finished_at: Date | string | null;
      last_succeeded_at: Date | string | null;
      processed: number;
      error: string | null;
    }>(sql`
      SELECT job, last_started_at, last_finished_at, last_succeeded_at, processed, error
      FROM shared.sweep_runs ORDER BY job`);
    return result.rows.map((r) => ({
      job: r.job,
      lastStartedAt: new Date(r.last_started_at),
      lastFinishedAt: toDate(r.last_finished_at),
      lastSucceededAt: toDate(r.last_succeeded_at),
      processed: r.processed,
      error: r.error,
    }));
  },

  async failedJobs(since) {
    // pg-boss crea su esquema al arrancar; sin él (tests, primer arranque) no hay trabajos.
    const exists = await db.execute<{ t: string | null }>(
      sql`SELECT to_regclass('pgboss.job')::text AS t`,
    );
    if (!exists.rows[0]?.t) return [];
    // El último intento terminado de cada trabajo (misma cola y misma clave o datos, D171).
    const result = await db.execute<{
      name: string;
      completed_on: Date | string;
      message: string | null;
    }>(sql`
      SELECT name, completed_on, output->>'message' AS message
      FROM (
        SELECT name, state, completed_on, output,
               row_number() OVER (
                 PARTITION BY name, coalesce(singleton_key, data::text)
                 ORDER BY created_on DESC
               ) AS rn
        FROM pgboss.job
        WHERE state IN ('completed', 'failed')
      ) j
      WHERE rn = 1 AND state = 'failed' AND completed_on >= ${since}
      ORDER BY completed_on DESC
      LIMIT ${MAX_FAILED_JOBS}`);
    return result.rows.map((r) => ({
      queue: r.name,
      failedAt: new Date(r.completed_on),
      error: r.message ? r.message.slice(0, MAX_ERROR_LENGTH) : null,
    }));
  },

  async pendingValuations() {
    const result = await db.execute<{ reason: string; n: number; models: number }>(sql`
      SELECT reason, count(*)::int AS n, count(DISTINCT model_alias_id)::int AS models
      FROM valuation.pending_valuations GROUP BY reason ORDER BY reason`);
    return {
      byReason: Object.fromEntries(result.rows.map((r) => [r.reason, r.n])),
      undecidedModels: result.rows.find((r) => r.reason === "model_pending")?.models ?? 0,
    };
  },

  async unknownPending(olderThan) {
    const result = await db.execute<{ valuation: number; attribution: number }>(sql`
      SELECT
        (SELECT count(*) FROM usage.usage_events e
         WHERE e.ingested_at < ${olderThan}
           AND NOT EXISTS (SELECT 1 FROM valuation.valuations v WHERE v.usage_event_id = e.id)
           AND NOT EXISTS (SELECT 1 FROM valuation.pending_valuations p WHERE p.usage_event_id = e.id)
        )::int AS valuation,
        (SELECT count(*) FROM usage.usage_events e
         WHERE e.ingested_at < ${olderThan}
           AND NOT EXISTS (SELECT 1 FROM attribution.attributions a WHERE a.usage_event_id = e.id)
        )::int AS attribution`);
    const row = result.rows[0];
    return { valuation: row?.valuation ?? 0, attribution: row?.attribution ?? 0 };
  },

  async chargeCodeIssues() {
    // Una issue cerrada con su tarea cerrada no es un problema: las dos están terminadas.
    const result = await db.execute<{
      id: string;
      canonical: string;
      number: number;
      title: string;
      error: ChargeCodeIssue["error"];
      ref: string | null;
    }>(sql`
      SELECT w.id, r.canonical, w.number, w.title, w.charge_code_error AS error,
             w.charge_code_ref AS ref
      FROM catalog.work_items w
      JOIN catalog.repositories r ON r.id = w.repository_id
      WHERE w.charge_code_error IS NOT NULL AND w.deleted_at IS NULL
        AND NOT (w.state = 'closed' AND w.charge_code_error = 'closed')
      ORDER BY w.updated_at DESC
      LIMIT ${MAX_ISSUES}`);
    return result.rows.map((r) => ({
      workItemId: r.id as Id<"WorkItem">,
      repository: r.canonical,
      number: r.number,
      title: r.title,
      error: r.error,
      chargeCodeRef: r.ref,
    }));
  },

  async missingPriceProviders() {
    // El último snapshot es el día más reciente en que se vio algún modelo (D137).
    const result = await db.execute<{ provider: string }>(sql`
      WITH latest AS (SELECT max(last_seen_on) AS day FROM pricing.catalog_models)
      SELECT DISTINCT s.fallback_price_provider AS provider
      FROM pricing.subscriptions s, latest
      WHERE s.fallback_price_provider IS NOT NULL AND latest.day IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM pricing.catalog_models c
          WHERE c.provider = s.fallback_price_provider AND c.last_seen_on = latest.day)
      ORDER BY 1`);
    return result.rows.map((r) => r.provider);
  },

  async lastWebhookAt() {
    const result = await db.execute<{ at: Date | string | null }>(
      sql`SELECT max(received_at) AS at FROM catalog.webhook_deliveries`,
    );
    return toDate(result.rows[0]?.at ?? null);
  },
});
