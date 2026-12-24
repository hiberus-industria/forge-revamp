// Un reinicio de Postgres no tumba forge-api ni forge-worker: el pool informa y sigue (issue #3).
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createBoss } from "../../src/main/boss.ts";
import { createDatabase, createPool, type PoolErrorReport } from "../../src/shared/db/client.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";

let testDb: TestDb | undefined;

beforeAll(async () => {
  testDb = await startTestDb();
});

afterAll(async () => {
  await stopTestDb(testDb);
});

/** Sondea hasta que `check` se cumple o vence el plazo (sin esperas fijas). */
const until = async (check: () => boolean, timeoutMs = 5000) => {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("plazo vencido");
    await new Promise((r) => setTimeout(r, 20));
  }
};

it("una conexión inactiva terminada por el servidor se informa y la siguiente consulta funciona", async () => {
  const url = testDb?.url ?? "";
  const reports: PoolErrorReport[] = [];
  const pool = createPool(url, "forge-test", (r) => reports.push(r));
  const { rows } = await pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
  const pid = rows[0]?.pid;
  expect(pool.idleCount).toBe(1);

  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query("SELECT pg_terminate_backend($1)", [pid]);
  await admin.end();

  // Sin listener, este error sería una excepción no capturada y Vitest fallaría el fichero.
  await until(() => reports.length > 0);
  expect(reports).toEqual([{ code: "57P01", message: expect.any(String) }]);
  const after = await pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
  expect(after.rows[0]?.pid).not.toBe(pid);
  await pool.end();
});

it("una conexión terminada dentro de una transacción rechaza la consulta, y el pool sigue", async () => {
  const { url, pool: admin } = testDb as TestDb;
  const pool = createPool(url, "forge-worker", () => {});
  const failed = createDatabase(pool).transaction(async (tx) => {
    const { rows } = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
    const waiting = tx.execute(sql`SELECT pg_sleep(60)`);
    await admin.query("SELECT pg_terminate_backend($1)", [rows[0]?.pid]);
    await waiting;
  });
  // Sin listener en la conexión, además de este rechazo habría una excepción no capturada.
  await expect(failed).rejects.toThrow();
  expect((await pool.query("SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
  await pool.end();
});

it("las conexiones del pool y de pg-boss llevan el nombre de su servicio", async () => {
  const { url, pool: admin } = testDb as TestDb;
  const pool = createPool(url, "forge-worker", () => {});
  const boss = createBoss(url, "forge-api", { supervise: false, schedule: false });
  try {
    await pool.query("SELECT 1");
    await boss.start();
    // `forge-test` son las del propio fichero: el otro test puede acabar de soltar la suya.
    const { rows } = await admin.query<{ name: string }>(
      `SELECT DISTINCT application_name AS name FROM pg_stat_activity
       WHERE datname = current_database() AND application_name <> 'forge-test' ORDER BY name`,
    );
    expect(rows.map((r) => r.name)).toEqual(["forge-api", "forge-worker"]);
  } finally {
    await boss.stop({ graceful: false });
    await pool.end();
  }
});
