// forge-worker: espera a que forge-api migre (D125) y arranca pg-boss.
import { PgBoss } from "pg-boss";
import { loadEnv } from "../shared/config/env.ts";
import { assertServerVersion, createPool, waitForSchema } from "../shared/db/client.ts";
import { createLogger } from "../shared/logging/logger.ts";

export const startWorker = async (): Promise<() => Promise<void>> => {
  const env = loadEnv();
  const logger = createLogger("forge-worker", env.LOG_LEVEL);
  const pool = createPool(env.DATABASE_URL);
  await assertServerVersion(pool);
  await waitForSchema(pool, { timeoutMs: env.SCHEMA_WAIT_SECONDS * 1000 });
  await pool.end();

  // pg-boss gestiona su propio esquema (`pgboss`). Los jobs llegan con cada módulo.
  const boss = new PgBoss({ connectionString: env.DATABASE_URL, schema: "pgboss" });
  boss.on("error", (error) => logger.error({ err: error }, "pg-boss error"));
  await boss.start();
  logger.info("forge-worker started");
  return async () => {
    await boss.stop({ graceful: true });
    logger.info("forge-worker stopped");
  };
};
