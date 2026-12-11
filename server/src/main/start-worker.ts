// forge-worker: espera a que forge-api migre (D125) y arranca pg-boss.
import { PgBoss } from "pg-boss";
import { ecbSource } from "../integrations/ecb/client.ts";
import { modelsDevSource } from "../integrations/modelsdev/client.ts";
import { createPricingModule, noClosedPeriods } from "../modules/pricing/index.ts";
import { createUsageHistory } from "../modules/usage/index.ts";
import { postgresAuditRecorder } from "../shared/audit/postgres.ts";
import { loadEnv } from "../shared/config/env.ts";
import {
  checkServerVersion,
  createDatabase,
  createPool,
  waitForSchema,
} from "../shared/db/client.ts";
import { type AsyncResult, ok, systemClock } from "../shared/kernel/index.ts";
import { createLogger } from "../shared/logging/logger.ts";
import { postgresSweepRecorder } from "../shared/sweeps/postgres.ts";
import { registerPricingJobs } from "./jobs/pricing.ts";
import type { StartupError, Stop } from "./run-service.ts";

export const startWorker = async (): AsyncResult<Stop, StartupError> => {
  const env = loadEnv();
  if (!env.ok) return env;
  const { value: config } = env;
  const logger = createLogger("forge-worker", config.LOG_LEVEL);
  const pool = createPool(config.DATABASE_URL);
  const ready = await checkServerVersion(pool).then(async (version) =>
    version.ok ? waitForSchema(pool, { timeoutMs: config.SCHEMA_WAIT_SECONDS * 1000 }) : version,
  );
  if (!ready.ok) {
    await pool.end();
    return ready;
  }
  const db = createDatabase(pool);
  const clock = systemClock;
  const pricing = createPricingModule({
    db,
    audit: postgresAuditRecorder(db, clock),
    clock,
    sweeps: postgresSweepRecorder(db, clock),
    catalog: modelsDevSource(),
    fx: ecbSource(),
    usage: createUsageHistory(db),
    closedPeriods: noClosedPeriods,
  });

  // pg-boss gestiona su propio esquema (`pgboss`). Cada módulo registra sus jobs.
  // OpenTelemetry (D130): spans `send`/`process {queue}` y métricas de mensajería; con
  // `propagateContext` el job continúa la traza de quien lo encoló.
  const boss = new PgBoss({
    connectionString: config.DATABASE_URL,
    schema: "pgboss",
    openTelemetry: { enabled: true, propagateContext: true },
  });
  boss.on("error", (error) => logger.error({ err: error }, "pg-boss error"));
  await boss.start();
  await registerPricingJobs(boss, pricing, logger);
  logger.info("forge-worker started");
  return ok(async () => {
    await boss.stop({ graceful: true });
    await pool.end();
    logger.info("forge-worker stopped");
  });
};
