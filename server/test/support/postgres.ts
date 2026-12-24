// Base de datos propia de cada fichero de integración, copiada de la plantilla ya migrada que
// prepara `global-setup.ts` en el único Postgres de la ejecución (10 § Testing).
import { randomUUID } from "node:crypto";
import pg from "pg";
import { inject } from "vitest";
import { createPool } from "../../src/shared/db/client.ts";

/** 57P01 `admin_shutdown`: el servidor terminó la conexión (al borrar la base, p. ej.). */
const ADMIN_SHUTDOWN = "57P01";

export interface TestDb {
  /** Pool de la aplicación (`createPool`, como en producción). */
  readonly pool: pg.Pool;
  /** URL de la base, para quien abre sus propias conexiones (pg-boss, un pool de prueba). */
  readonly url: string;
  readonly name: string;
  /** Mientras se cierra, una conexión terminada por el servidor es lo esperado. */
  closing: boolean;
}

const adminUrl = () => inject("postgresAdminUrl");

const withDatabase = (url: string, database: string) => {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
};

const admin = async <T>(run: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ connectionString: adminUrl() });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
};

/** Crea una base nueva copiando la plantilla migrada y devuelve su pool. */
export const startTestDb = async (): Promise<TestDb> => {
  const name = `forge_test_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  await admin((c) => c.query(`CREATE DATABASE ${name} TEMPLATE ${inject("postgresTemplate")}`));
  const url = withDatabase(adminUrl(), name);
  const db: TestDb = {
    url,
    name,
    closing: false,
    pool: createPool(url, "forge-test", (report) => {
      if (db.closing && report.code === ADMIN_SHUTDOWN) return;
      // Fuera del cierre, una conexión perdida es un fallo del test: que se vea.
      throw new Error(`postgres idle connection lost (${report.code}): ${report.message}`);
    }),
  };
  return db;
};

/**
 * Cierre seguro: termina el pool y después borra la base, terminando las conexiones que queden
 * (pg-boss, pools del propio test). `pool.end()` resuelve antes de cerrar los sockets: un 57P01
 * que llegue entonces se ignora.
 */
export const stopTestDb = async (db: TestDb | undefined): Promise<void> => {
  if (!db) return;
  db.closing = true;
  await db.pool.end();
  await admin((c) => c.query(`DROP DATABASE IF EXISTS ${db.name} WITH (FORCE)`));
};
