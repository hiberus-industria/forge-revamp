// Un reinicio de Postgres no tumba forge-api ni forge-worker: el pool informa y sigue (issue #3).
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createPool, type PoolErrorReport } from "../../src/shared/db/client.ts";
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
  const pool = createPool(url, (r) => reports.push(r));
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
