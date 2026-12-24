import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { metrics } from "@opentelemetry/api";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { type AsyncResult, err, ok } from "../kernel/index.ts";

export type Database = NodePgDatabase;
/** Una transacción abierta: lo que recibe el callback de `db.transaction`. */
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Carpeta de migraciones SQL generadas por Drizzle Kit (`server/drizzle`). */
export const MIGRATIONS_FOLDER = resolve(import.meta.dirname, "../../../drizzle");

/** Postgres mínimo: `UNIQUE NULLS NOT DISTINCT` (07-data-model). */
const MIN_SERVER_VERSION = 150000;

/** Clave del bloqueo advisory de las migraciones (constante arbitraria, propia de Forge). */
const MIGRATION_LOCK_KEY = 4_216_100_001;

const poolErrors = metrics.getMeter("forge.db").createCounter("forge.db.pool.errors", {
  description: "Errores de conexiones inactivas del pool de Postgres (p. ej. un reinicio)",
  unit: "{error}",
});

/** Lo que se registra de un error del pool: código y mensaje, nunca la consulta ni sus valores. */
export interface PoolErrorReport {
  readonly code: string | null;
  readonly message: string;
}

/**
 * Pool con la sesión en UTC: nada depende de la zona del Postgres compartido (10 § Despliegue).
 * Una conexión inactiva que se cae (reinicio o `pg_terminate_backend`) emite `error` en el pool;
 * sin listener, Node lo trata como excepción no capturada y el proceso cae. Aquí se informa y el
 * pool la descarta: la siguiente consulta abre otra. La que se cae dentro de una transacción emite
 * `error` en la propia conexión, que entonces no escucha el pool. `applicationName` es el servicio que
 * se conecta, para saber en `pg_stat_activity` si sigue en marcha.
 */
export const createPool = (
  connectionString: string,
  applicationName: string,
  onIdleError: (report: PoolErrorReport) => void,
): pg.Pool => {
  const pool = new pg.Pool({
    connectionString,
    application_name: applicationName,
    options: "-c TimeZone=UTC",
    max: 10,
  });
  pool.on("error", (error: Error & { code?: unknown }) => {
    const code = typeof error.code === "string" ? error.code : null;
    poolErrors.add(1, { "db.response.status_code": code ?? "unknown" });
    onIdleError({ code, message: error.message });
  });
  // Aquí no hay nada que hacer: la consulta en curso, o la siguiente, ya se rechaza con el fallo.
  pool.on("connect", (client) => client.on("error", () => {}));
  return pool;
};

export const createDatabase = (pool: pg.Pool): Database => drizzle({ client: pool });

export interface UnsupportedPostgres {
  readonly kind: "unsupported_postgres";
  /** `server_version_num` del servidor (p. ej. 140011). */
  readonly version: number;
}

/** Forge no arranca contra un Postgres < 15 (10 § Despliegue). */
export const checkServerVersion = async (
  pool: pg.Pool,
): AsyncResult<number, UnsupportedPostgres> => {
  const { rows } = await pool.query<{ server_version_num: string }>("SHOW server_version_num");
  const version = Number(rows[0]?.server_version_num);
  return version >= MIN_SERVER_VERSION
    ? ok(version)
    : err({ kind: "unsupported_postgres", version });
};

/**
 * Aplica las migraciones pendientes con un bloqueo advisory, para que dos arranques a la vez no
 * las ejecuten dos veces. Solo lo hace forge-api; las migraciones son compatibles con la versión
 * anterior del código (expandir/contraer, D125).
 */
export const runMigrations = async (pool: pg.Pool, folder = MIGRATIONS_FOLDER): Promise<void> => {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    try {
      await migrate(drizzle({ client }), { migrationsFolder: folder });
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
    }
  } finally {
    client.release();
  }
};

/** Número de migraciones que trae esta imagen (según el journal de Drizzle Kit). */
export const expectedMigrations = (folder = MIGRATIONS_FOLDER): number => {
  const journal = JSON.parse(readFileSync(resolve(folder, "meta/_journal.json"), "utf8")) as {
    entries: unknown[];
  };
  return journal.entries.length;
};

/** Migraciones aplicadas en la base; 0 si aún no tiene ninguna. */
export const appliedMigrations = async (ex: Database | Transaction): Promise<number> => {
  const { rows } = await ex.execute<{ n: string | null }>(
    sql`SELECT to_regclass('drizzle.__drizzle_migrations')::text AS n`,
  );
  if (!rows[0]?.n) return 0;
  const count = await ex.execute<{ c: string }>(
    sql`SELECT count(*)::text AS c FROM drizzle.__drizzle_migrations`,
  );
  return Number(count.rows[0]?.c ?? 0);
};

export interface SchemaNotReady {
  readonly kind: "schema_not_ready";
  readonly applied: number;
  readonly expected: number;
  readonly waitedMs: number;
}

/**
 * forge-worker no migra: espera a que forge-api haya aplicado las migraciones de su misma imagen
 * (D125). Si no llegan a tiempo, devuelve el error; el proceso sale y Docker lo reinicia.
 */
export const waitForSchema = async (
  pool: pg.Pool,
  {
    timeoutMs,
    pollMs = 2000,
    folder = MIGRATIONS_FOLDER,
  }: { timeoutMs: number; pollMs?: number; folder?: string },
): AsyncResult<void, SchemaNotReady> => {
  const expected = expectedMigrations(folder);
  const db = createDatabase(pool);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const applied = await appliedMigrations(db);
    if (applied >= expected) return ok(undefined);
    if (Date.now() >= deadline) {
      return err({ kind: "schema_not_ready", applied, expected, waitedMs: timeoutMs });
    }
    await sleep(pollMs);
  }
};
