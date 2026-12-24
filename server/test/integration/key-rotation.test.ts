// Aceptación de P5.5a (D219) con Postgres real: con dos versiones en el anillo, arrancar el worker
// deja todas las claves de Redmine con la activa, y se leen sin la antigua; la que no se puede leer
// se cuenta y no impide seguir, y una clave guardada mientras tanto no se pisa.
import { randomBytes, randomUUID } from "node:crypto";
import type pg from "pg";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resealTrackerKeys } from "../../src/main/tracker.ts";
import { createTrackerKeyStore, type PersonId } from "../../src/modules/identity/index.ts";
import { type KeyRing, parseKeyRing } from "../../src/shared/crypto/key-ring.ts";
import { createDatabase } from "../../src/shared/db/client.ts";
import { systemClock } from "../../src/shared/kernel/index.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";

let testDb: TestDb | undefined;
let pool: pg.Pool;

const K1 = randomBytes(32).toString("base64");
const K2 = randomBytes(32).toString("base64");
const ringOf = (raw: string): KeyRing => {
  const ring = parseKeyRing(raw);
  if (!ring.ok) throw new Error(ring.error);
  return ring.value;
};
const before = ringOf(`1:${K1}`);
const rotating = ringOf(`2:${K2},1:${K1}`);
const after = ringOf(`2:${K2}`);

beforeAll(async () => {
  testDb = await startTestDb();
  pool = testDb.pool;
}, 120_000);

afterAll(async () => {
  await stopTestDb(testDb);
});

beforeEach(async () => {
  await pool.query("DELETE FROM identity.credentials");
});

const addKey = async (
  ring: KeyRing,
  secret: string,
  { invalid = false, deactivated = false } = {},
): Promise<PersonId> => {
  const id = randomUUID();
  const sealed = ring.seal(secret);
  await pool.query(
    `INSERT INTO identity.persons (id, keycloak_sub, email, name, created_at, deactivated_at)
     VALUES ($1, $2, $3, 'Persona', now(), $4)`,
    [id, `sub-${id}`, `${id}@hiberus.test`, deactivated ? new Date() : null],
  );
  await pool.query(
    `INSERT INTO identity.credentials (person_id, system, secret_ciphertext, key_version,
       external_login, last4, invalid_at, updated_at)
     VALUES ($1, 'redmine', $2, $3, 'login', '0000', $4, '2026-12-01T00:00:00Z')`,
    [id, sealed.ciphertext, sealed.keyVersion, invalid ? new Date() : null],
  );
  return id as PersonId;
};

const row = async (id: string) =>
  (
    await pool.query(
      `SELECT secret_ciphertext AS ciphertext, key_version AS "keyVersion", invalid_at, updated_at
       FROM identity.credentials WHERE person_id = $1`,
      [id],
    )
  ).rows[0];

/** Lo que hace el worker al arrancar, con su log. */
const start = async (ring: KeyRing) => {
  const lines: string[] = [];
  const logger = pino({ base: null }, { write: (line: string) => void lines.push(line) });
  const store = createTrackerKeyStore({
    db: createDatabase(pool),
    ring,
    clock: systemClock,
    onUnreadable: (personId, reason) => logger.error({ personId, reason }, "unreadable"),
  });
  await resealTrackerKeys(store, logger);
  return { store, log: lines.map((l) => JSON.parse(l)), raw: lines.join("") };
};

describe("rotación de las claves de cifrado (D219)", () => {
  it("al arrancar, ninguna fila usa la versión antigua y las claves se leen sin ella", async () => {
    const ana = await addKey(before, "clave-ana");
    const invalid = await addKey(before, "clave-invalida", { invalid: true });
    const left = await addKey(before, "clave-baja", { deactivated: true });
    const fresh = await addKey(rotating, "clave-nueva");
    const untouched = await row(fresh);

    const { log, raw } = await start(rotating);
    expect(log.at(-1)).toMatchObject({ resealed: 3, unreadable: 0, byVersion: { "2": 4 } });

    for (const [id, secret] of [
      [ana, "clave-ana"],
      [invalid, "clave-invalida"],
      [left, "clave-baja"],
    ] as const) {
      const r = await row(id);
      expect(after.open(r)).toEqual({ ok: true, value: secret });
      // Cambia cómo se guarda, no la clave: ni su fecha ni su estado.
      expect(r.updated_at).toEqual(new Date("2026-12-01T00:00:00Z"));
      expect(raw).not.toContain(secret);
      expect(raw).not.toContain(r.ciphertext.toString("base64"));
    }
    expect((await row(invalid)).invalid_at).not.toBeNull();
    expect(await row(fresh)).toEqual(untouched);

    // Retirada la versión antigua, el envío sigue encontrando la clave de cada persona.
    const { store, log: next } = await start(after);
    expect(await store.keyOf(ana)).toBe("clave-ana");
    expect(await store.keyOf(invalid)).toBeNull();
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ resealed: 0, unreadable: 0, byVersion: { "2": 4 } });
    const audit = await pool.query("SELECT count(*)::int AS n FROM shared.audit_log");
    expect(audit.rows[0].n).toBe(0);
  });

  it("una fila que no se puede leer se cuenta, se queda como está y no impide seguir", async () => {
    const lost = await addKey(ringOf(`0:${randomBytes(32).toString("base64")}`), "perdida");
    const corrupt = await addKey(before, "alterada");
    await pool.query(
      "UPDATE identity.credentials SET secret_ciphertext = '\\x00' WHERE person_id = $1",
      [corrupt],
    );
    const ana = await addKey(before, "clave-ana");
    const lostBefore = await row(lost);

    const { log } = await start(rotating);
    expect(log.at(-1)).toMatchObject({
      resealed: 1,
      unreadable: 2,
      byVersion: { "0": 1, "1": 1, "2": 1 },
    });
    expect(log.filter((l) => l.msg === "unreadable").map((l) => [l.personId, l.reason])).toEqual(
      expect.arrayContaining([
        [lost, "unknown_key_version"],
        [corrupt, "corrupt"],
      ]),
    );
    expect(await row(lost)).toEqual(lostBefore);
    expect(after.open(await row(ana))).toEqual({ ok: true, value: "clave-ana" });
  });

  it("no pisa la clave que la persona guarda mientras tanto", async () => {
    const ana = await addKey(before, "clave-vieja");
    const saved = rotating.seal("clave-nueva");
    const store = createTrackerKeyStore({
      db: createDatabase(pool),
      ring: rotating,
      clock: systemClock,
      onUnreadable: () => {},
    });
    // Un bloqueo de la fila hace esperar a la escritura hasta que la otra termina.
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query(
      `UPDATE identity.credentials SET secret_ciphertext = $2, key_version = $3 WHERE person_id = $1`,
      [ana, saved.ciphertext, saved.keyVersion],
    );
    const running = store.reseal();
    await waitForLock();
    await client.query("COMMIT");
    client.release();
    expect(await running).toEqual({ resealed: 0, unreadable: 0, byVersion: { "2": 1 } });
    expect(after.open(await row(ana))).toEqual({ ok: true, value: "clave-nueva" });
  });
});

/** Espera a que alguna sesión esté parada en un bloqueo de esta base. */
const waitForLock = async () => {
  for (let i = 0; i < 200; i += 1) {
    const { rows } = await pool.query(
      `SELECT 1 FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if (rows.length) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("la escritura no llegó a esperar el bloqueo");
};
