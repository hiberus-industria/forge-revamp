import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import type pg from "pg";
import { createPool, runMigrations } from "../../src/shared/db/client.ts";

/** Postgres real en un contenedor (la versión mínima que exige Forge), ya migrado. */
export const startPostgres = async (): Promise<{
  container: StartedPostgreSqlContainer;
  pool: pg.Pool;
  url: string;
}> => {
  const container = await new PostgreSqlContainer("postgres:15-alpine").start();
  const url = container.getConnectionUri();
  const pool = createPool(url, () => {});
  await runMigrations(pool);
  return { container, pool, url };
};
