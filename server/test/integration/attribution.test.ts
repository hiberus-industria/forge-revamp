// Aceptación de P2.3b con Postgres real: el barrido `attribution.resolve` imputa lo ingerido sin
// pasos manuales (D102), el recálculo solo toca lo afectado (05), las asignaciones manuales y
// `forge use` siguen D98, y los días confirmados no se mueven hasta reabrirlos (D70).
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type AttributionModule,
  createAttributionModule,
  type Target,
} from "../../src/modules/attribution/index.ts";
import { createCatalogLookups } from "../../src/modules/catalog/index.ts";
import { createPeriodsModule } from "../../src/modules/periods/index.ts";
import { postgresAuditRecorder } from "../../src/shared/audit/postgres.ts";
import { createDatabase } from "../../src/shared/db/client.ts";
import { type Clock, type Day, type Id, newId, periodOf } from "../../src/shared/kernel/index.ts";
import { postgresSweepRecorder } from "../../src/shared/sweeps/postgres.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";
import { settledUsageHistory } from "../support/usage.ts";

let testDb: TestDb | undefined;
let pool: pg.Pool;
let attribution: AttributionModule;

let now = new Date("2026-12-14T09:00:00Z");
const clock: Clock = { now: () => new Date(now) };

const INTERNAL = "01938000-0000-7000-8000-000000000100";

/**
 * Un mundo propio para cada test: persona, dispositivo, sesión, proyecto, repos (con nombres
 * únicos), partidas (tareas Redmine) e issues por nombre. Ningún test ve los datos de otro.
 * Deja el reloj en el lunes 14 de diciembre a las 10:00 de Madrid.
 */
const world = async () => {
  now = new Date("2026-12-14T09:00:00Z");
  const suffix = randomUUID().slice(0, 8);
  const person = randomUUID() as Id<"Person">;
  const device = randomUUID();
  const session = randomUUID();
  const project = randomUUID();
  const repo = randomUUID();
  const otherRepo = randomUUID();
  const repoName = `github.com/hiberus/picking-${suffix}`;
  const aliasName = `github.com/hiberus/old-picking-${suffix}`;
  const otherName = `github.com/hiberus/other-${suffix}`;
  await pool.query(
    `INSERT INTO usage.sessions (id, device_id, tool_kind, external_id, started_at, last_event_at)
     VALUES ($1, $2, 'claude_code', 's1', now(), now())`,
    [session, device],
  );
  await pool.query("INSERT INTO catalog.projects (id, client_id, name) VALUES ($1, $2, 'Forge')", [
    project,
    INTERNAL,
  ]);
  await pool.query(
    `INSERT INTO catalog.repositories (id, canonical, aliases)
     VALUES ($1, $3, ARRAY[$4]), ($2, $5, '{}')`,
    [repo, otherRepo, `github.com/hiberus/Picking-${suffix}`, aliasName, otherName],
  );

  const addChargeCode = async (name: string, status = "open") => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO catalog.charge_codes (id, project_id, name, status, synced_at)
       VALUES ($1, $2, $3, $4, now())`,
      [id, project, name, status],
    );
    return id;
  };
  const addWorkItem = async (number: number, chargeCodeId: string | null, inRepo = repo) => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO catalog.work_items (id, repository_id, number, title, state, charge_code_id, updated_at)
       VALUES ($1, $2, $3, 'issue', 'open', $4, now())`,
      [id, inRepo, number, chargeCodeId],
    );
    return id;
  };
  const addEvent = async (e: { at: string; repo?: string | null; branch?: string | null }) => {
    const id = newId<"UsageEvent">();
    const at = new Date(e.at);
    await pool.query(
      `INSERT INTO usage.usage_events (id, event_id, person_id, device_id, session_id, tool_kind,
         provider_raw, model_raw, occurred_at, period, tok_input, tok_output, tok_cache_read,
         tok_cache_write_5m, tok_cache_write_1h, tok_reasoning, speed, parser_rev, estimated,
         ingested_at, ctx_repo, ctx_branch)
       VALUES ($1, $2, $3, $4, $5, 'claude_code', 'anthropic', 'claude-sonnet-5-5', $6, $7,
         1, 1, 0, 0, 0, 0, 'standard', 1, false, now(), $8, $9)`,
      [
        id,
        `evt-${id}`,
        person,
        device,
        session,
        at,
        periodOf(at),
        e.repo === undefined ? repoName : e.repo,
        e.branch ?? null,
      ],
    );
    return id;
  };

  const T = {
    t56: await addChargeCode("Diseño de la SPA"),
    t9: await addChargeCode("Reuniones"),
    t60: await addChargeCode("Exportar a CSV"),
    t70: await addChargeCode("Soporte"),
    t152: await addChargeCode("Informe"),
    closed: await addChargeCode("Cerrada", "closed"),
  };
  const W = {
    i56: await addWorkItem(56, T.t56),
    i60: await addWorkItem(60, null),
    i70: await addWorkItem(70, T.t70),
    i80: await addWorkItem(80, null),
    i90: await addWorkItem(90, T.t56),
    i152: await addWorkItem(152, T.t152),
    i2026: await addWorkItem(2026, T.t70),
    other56: await addWorkItem(56, T.t9, otherRepo),
  };
  // Rama vinculada oficialmente (linkedBranches) sin número en el nombre.
  await pool.query(
    `INSERT INTO catalog.work_item_branches (work_item_id, repository_id, branch)
     VALUES ($1, $2, 'pantalla-login')`,
    [W.i56, repo],
  );
  return { person, project, repo, aliasName, otherName, T, W, addEvent, addWorkItem };
};

interface Row {
  status: string;
  source: string | null;
  charge_code_id: string | null;
  work_item_id: string | null;
  work_item_source: string | null;
  frozen_at: Date | null;
  version: number;
}
const row = async (id: string) =>
  (await pool.query("SELECT * FROM attribution.attributions WHERE usage_event_id = $1", [id]))
    .rows[0] as Row | undefined;

const chargeCode = (id: string): Target => ({ kind: "charge_code", id: id as never });
const workItem = (id: string): Target => ({ kind: "work_item", id: id as never });
const ev = (id: string) => id as Id<"UsageEvent">;

/**
 * Imputa lo pendiente de otros tests (mismo fichero, base propia) para que los recuentos del
 * barrido sean solo los del test que lo llama.
 */
const drain = async () => {
  for (;;) if ((await attribution.sweep()).changed === 0) return;
};

beforeAll(async () => {
  testDb = await startTestDb();
  pool = testDb.pool;
  const db = createDatabase(pool);
  attribution = createAttributionModule({
    db,
    usage: settledUsageHistory(db),
    catalog: createCatalogLookups(db),
    periods: createPeriodsModule({ db }),
    audit: postgresAuditRecorder(db, clock),
    sweeps: postgresSweepRecorder(db, clock),
    clock,
  });
  // Datos de referencia que ningún test cambia.
  await pool.query(
    "INSERT INTO periods.periods (period, status, closed_at) VALUES ('2026-11', 'closed', now())",
  );
}, 120_000);

afterAll(async () => {
  await stopTestDb(testDb);
});

describe("barrido attribution.resolve", () => {
  it("imputa lo ingerido antes de desplegar, sin pasos manuales", async () => {
    const { T, W, addEvent, aliasName, otherName } = await world();
    await drain();
    const linked = await addEvent({ at: "2026-12-10T10:00:00Z", branch: "pantalla-login" });
    const noTask = await addEvent({ at: "2026-12-10T10:05:00Z", branch: "60-exportar" });
    const noRepo = await addEvent({ at: "2026-12-10T10:10:00Z", repo: null });
    const feat = await addEvent({ at: "2026-12-10T10:15:00Z", branch: "feat/152-exportar-csv" });
    const release = await addEvent({ at: "2026-12-10T10:20:00Z", branch: "release/2026-12" });
    const alias = await addEvent({ at: "2026-12-10T10:25:00Z", repo: aliasName, branch: "56-x" });
    const otherRepo = await addEvent({
      at: "2026-12-10T10:30:00Z",
      repo: otherName,
      branch: "56-x",
    });
    // Uso tardío de un mes cerrado: también se imputa (invariante 7).
    const lateClosed = await addEvent({ at: "2026-11-20T10:00:00Z", branch: "60-exportar" });

    const r = await attribution.sweep();
    expect(r.changed).toBe(8);

    // Rama vinculada a una issue con tarea → esa tarea y su issue.
    expect(await row(linked)).toMatchObject({
      status: "resolved",
      source: "work_item",
      charge_code_id: T.t56,
      work_item_id: W.i56,
      work_item_source: "branch",
      version: 1,
    });
    // Issue sin tarea → sin resolver, con la issue.
    expect(await row(noTask)).toMatchObject({
      status: "unresolved",
      charge_code_id: null,
      work_item_id: W.i60,
    });
    // Sin rama ni asignación → sin resolver.
    expect(await row(noRepo)).toMatchObject({ status: "unresolved", work_item_id: null });
    // feat/152-x resuelve la #152; release/2026-12 no (aunque exista la #2026).
    expect(await row(feat)).toMatchObject({ charge_code_id: T.t152, work_item_id: W.i152 });
    expect(await row(release)).toMatchObject({ status: "unresolved", work_item_id: null });
    // El clon con el nombre antiguo del repo casa por alias (D118); el número es de cada repo.
    expect(await row(alias)).toMatchObject({ charge_code_id: T.t56, work_item_id: W.i56 });
    expect(await row(otherRepo)).toMatchObject({ charge_code_id: T.t9, work_item_id: W.other56 });
    expect(await row(lateClosed)).toMatchObject({ status: "unresolved", work_item_id: W.i60 });
  });

  it("repetirlo no escribe nada", async () => {
    const { addEvent } = await world();
    const linked = await addEvent({ at: "2026-12-10T10:00:00Z", branch: "pantalla-login" });
    await drain();
    expect((await row(linked))?.version).toBe(1);
    const r = await attribution.sweep();
    expect(r).toMatchObject({ changed: 0, written: 0 });
    expect((await row(linked))?.version).toBe(1);
  });

  it("recoge sola una issue nueva con tarea (red de seguridad, D102)", async () => {
    const { T, addEvent, addWorkItem } = await world();
    const id = await addEvent({ at: "2026-12-10T11:00:00Z", branch: "61-nueva" });
    await drain();
    expect(await row(id)).toMatchObject({ status: "unresolved", work_item_id: null });
    const i61 = await addWorkItem(61, T.t9);
    const r = await attribution.sweep();
    expect(r.written).toBe(1);
    expect(await row(id)).toMatchObject({ charge_code_id: T.t9, work_item_id: i61 });
  });
});

describe("attribution.recompute", () => {
  it("una issue sin tarea se resuelve al darle tarea, y solo se toca lo afectado", async () => {
    const { T, W, addEvent } = await world();
    const linked = await addEvent({ at: "2026-12-10T10:00:00Z", branch: "pantalla-login" });
    const noTask = await addEvent({ at: "2026-12-10T10:05:00Z", branch: "60-exportar" });
    const lateClosed = await addEvent({ at: "2026-11-20T10:00:00Z", branch: "60-exportar" });
    await drain();
    await pool.query("UPDATE catalog.work_items SET charge_code_id = $1 WHERE id = $2", [
      T.t60,
      W.i60,
    ]);
    const r = await attribution.recompute({ kind: "work_items", ids: [W.i60 as never] });
    expect(r).toEqual({ seen: 1, written: 1 });
    expect(await row(noTask)).toMatchObject({
      status: "resolved",
      source: "work_item",
      charge_code_id: T.t60,
      work_item_id: W.i60,
      version: 2,
    });
    // El mes cerrado no se mueve (invariante 7) y lo demás ni se lee.
    expect(await row(lateClosed)).toMatchObject({ status: "unresolved", version: 1 });
    expect((await row(linked))?.version).toBe(1);
  });

  it("una tarea cerrada en Redmine deja sus usos «Sin tarea», con la issue (D119)", async () => {
    const { T, W, addEvent } = await world();
    const feat = await addEvent({ at: "2026-12-10T10:15:00Z", branch: "feat/152-exportar-csv" });
    await drain();
    expect(await row(feat)).toMatchObject({ status: "resolved", charge_code_id: T.t152 });
    await pool.query("UPDATE catalog.charge_codes SET status = 'closed' WHERE id = $1", [T.t152]);
    await attribution.recompute({ kind: "charge_codes", ids: [T.t152 as never] });
    expect(await row(feat)).toMatchObject({ status: "unresolved", work_item_id: W.i152 });
    await pool.query("UPDATE catalog.charge_codes SET status = 'open' WHERE id = $1", [T.t152]);
    await attribution.recompute({ kind: "charge_codes", ids: [T.t152 as never] });
    expect(await row(feat)).toMatchObject({ status: "resolved", charge_code_id: T.t152 });
  });

  it("una rama recién vinculada mueve sus usos a la issue", async () => {
    const { T, W, repo, addEvent } = await world();
    const id = await addEvent({ at: "2026-12-10T12:00:00Z", branch: "mejoras-exportar" });
    await drain();
    expect(await row(id)).toMatchObject({ status: "unresolved", work_item_id: null });
    await pool.query(
      `INSERT INTO catalog.work_item_branches (work_item_id, repository_id, branch)
       VALUES ($1, $2, 'mejoras-exportar')`,
      [W.i70, repo],
    );
    const r = await attribution.recompute({
      kind: "branches",
      repositoryId: repo as never,
      branches: ["mejoras-exportar"],
    });
    expect(r.written).toBe(1);
    expect(await row(id)).toMatchObject({ charge_code_id: T.t70, work_item_id: W.i70 });
  });
});

describe("asignación manual y forge use (D98)", () => {
  it("forge use en una tarea → esa tarea, y el uso sigue contando en la issue de la rama", async () => {
    const { person, T, W, addEvent } = await world();
    const set = await attribution.setActiveContext(person, chargeCode(T.t9));
    expect(set.ok).toBe(true);
    const id = await addEvent({ at: "2026-12-14T09:30:00Z", branch: "56-x" });
    await drain();
    expect(await row(id)).toMatchObject({
      status: "resolved",
      source: "active_context",
      charge_code_id: T.t9,
      work_item_id: W.i56,
      work_item_source: "branch",
    });

    // La asignación manual gana al contexto activo y a la rama, y conserva la issue #56.
    const assigned = await attribution.assign(person, [ev(id)], chargeCode(T.t70));
    expect(assigned).toEqual({ ok: true, value: { assigned: 1 } });
    expect(await row(id)).toMatchObject({
      source: "manual",
      charge_code_id: T.t70,
      work_item_id: W.i56,
      work_item_source: "branch",
    });

    // Fuera de la ventana del contexto, la rama manda otra vez.
    now = new Date("2026-12-14T10:00:00Z");
    await attribution.clearActiveContext(person);
    const later = await addEvent({ at: "2026-12-14T10:30:00Z", branch: "56-x" });
    await drain();
    expect(await row(later)).toMatchObject({ source: "work_item", charge_code_id: T.t56 });
  });

  it("asignar a una issue sin tarea no resuelve; después, la tarea elegida conserva la issue", async () => {
    const { person, T, W, addEvent } = await world();
    const id = await addEvent({ at: "2026-12-14T08:00:00Z", repo: null });
    await drain();
    await attribution.assign(person, [ev(id)], workItem(W.i80));
    expect(await row(id)).toMatchObject({
      status: "unresolved",
      work_item_id: W.i80,
      work_item_source: "manual",
    });
    await attribution.assign(person, [ev(id)], chargeCode(T.t9));
    expect(await row(id)).toMatchObject({
      status: "resolved",
      source: "manual",
      charge_code_id: T.t9,
      work_item_id: W.i80,
      work_item_source: "manual",
    });
  });

  it("reasignar dos veces y deshacer dejan en audit_log los usos y su destino anterior (D124)", async () => {
    const { person, T, W, addEvent } = await world();
    const id = await addEvent({ at: "2026-12-14T08:00:00Z", branch: "56-x" });
    const other = await addEvent({ at: "2026-12-14T08:05:00Z", repo: null });
    await drain();
    await attribution.assign(person, [ev(id), ev(other)], chargeCode(T.t70));
    await attribution.assign(person, [ev(id)], chargeCode(T.t9));
    await attribution.unassign(person, [ev(id)]);
    // Ya sin asignación manual: no hay nada que deshacer ni que registrar.
    await attribution.unassign(person, [ev(id)]);

    const { rows } = await pool.query(
      `SELECT action, entity_id, payload FROM shared.audit_log
       WHERE actor_person_id = $1 ORDER BY id`,
      [person],
    );
    const branch = { workItemId: W.i56, workItemSource: "branch" };
    const nowhere = { chargeCodeId: null, source: null, workItemId: null, workItemSource: null };
    expect(rows).toEqual([
      {
        action: "attribution.assign",
        entity_id: T.t70,
        payload: {
          usageEvents: 2,
          previous: [
            { usageEventId: id, chargeCodeId: T.t56, source: "work_item", ...branch },
            { usageEventId: other, ...nowhere },
          ],
        },
      },
      {
        action: "attribution.assign",
        entity_id: T.t9,
        payload: {
          usageEvents: 1,
          previous: [{ usageEventId: id, chargeCodeId: T.t70, source: "manual", ...branch }],
        },
      },
      {
        action: "attribution.unassign",
        entity_id: person,
        payload: {
          usageEvents: 1,
          previous: [{ usageEventId: id, chargeCodeId: T.t9, source: "manual", ...branch }],
        },
      },
    ]);
  });

  it("una asignación de hoy no afecta a usos de otros días del mismo repo", async () => {
    const { person, T, addEvent } = await world();
    const today = await addEvent({ at: "2026-12-14T08:30:00Z", branch: "spike/mqtt-pruebas" });
    const yesterday = await addEvent({ at: "2026-12-13T08:30:00Z", branch: "spike/mqtt-pruebas" });
    await drain();
    await attribution.assign(person, [ev(today)], chargeCode(T.t9));
    expect(await row(today)).toMatchObject({ status: "resolved", charge_code_id: T.t9 });
    expect(await row(yesterday)).toMatchObject({ status: "unresolved", version: 1 });
  });

  it("rechaza usos ajenos, de meses cerrados y destinos que no admiten imputación", async () => {
    const { person, T, addEvent } = await world();
    const noRepo = await addEvent({ at: "2026-12-10T10:10:00Z", repo: null });
    const lateClosed = await addEvent({ at: "2026-11-20T10:00:00Z", branch: "60-exportar" });
    await drain();
    expect(await attribution.assign(person, [ev(randomUUID())], chargeCode(T.t9))).toEqual({
      ok: false,
      error: { kind: "not_found" },
    });
    expect(await attribution.assign(person, [ev(lateClosed)], chargeCode(T.t9))).toEqual({
      ok: false,
      error: { kind: "period_closed" },
    });
    expect(await attribution.assign(person, [ev(noRepo)], chargeCode(T.closed))).toEqual({
      ok: false,
      error: { kind: "unknown_target" },
    });
    expect(await attribution.setActiveContext(person, workItem(randomUUID()))).toEqual({
      ok: false,
      error: { kind: "unknown_target" },
    });
  });
});

describe("días confirmados (D70)", () => {
  const day = "2026-12-11" as Day;

  it("un uso de un día confirmado no se mueve al cambiar la tarea de su issue, y sí tras reabrir", async () => {
    const { person, T, W, addEvent } = await world();
    const id = await addEvent({ at: "2026-12-11T10:00:00Z", branch: "90-informe" });
    await drain();
    expect(await row(id)).toMatchObject({ charge_code_id: T.t56, frozen_at: null });

    expect(await attribution.confirmDay(person, day)).toEqual({ ok: true, value: { frozen: 1 } });
    expect((await row(id))?.frozen_at).not.toBeNull();

    await pool.query("UPDATE catalog.work_items SET charge_code_id = $1 WHERE id = $2", [
      T.t70,
      W.i90,
    ]);
    await attribution.recompute({ kind: "work_items", ids: [W.i90 as never] });
    await drain();
    expect(await row(id)).toMatchObject({ charge_code_id: T.t56 });
    expect(await attribution.assign(person, [ev(id)], chargeCode(T.t9))).toEqual({
      ok: false,
      error: { kind: "day_confirmed" },
    });

    // Un uso que llega después de confirmar (dispositivo sin red) se imputa y nace congelado.
    const late = await addEvent({ at: "2026-12-11T18:00:00Z", branch: "90-informe" });
    await drain();
    expect(await row(late)).toMatchObject({ charge_code_id: T.t70 });
    expect((await row(late))?.frozen_at).not.toBeNull();

    expect(await attribution.reopenDay(person, day)).toEqual({
      ok: true,
      value: { recomputed: 1 },
    });
    expect(await row(id)).toMatchObject({ charge_code_id: T.t70, frozen_at: null });
    expect((await row(late))?.frozen_at).toBeNull();
  });

  it("no se confirma ni reabre un día de un mes cerrado", async () => {
    const { person } = await world();
    expect(await attribution.confirmDay(person, "2026-11-20" as Day)).toEqual({
      ok: false,
      error: { kind: "period_closed" },
    });
    expect(await attribution.reopenDay(person, "2026-11-20" as Day)).toEqual({
      ok: false,
      error: { kind: "period_closed" },
    });
  });
});

describe("v_event_costs", () => {
  it("lleva la imputación: partida, proyecto, cliente e issue", async () => {
    const { T, W, project, addEvent } = await world();
    const linked = await addEvent({ at: "2026-12-10T10:00:00Z", branch: "pantalla-login" });
    await drain();
    await pool.query(
      `INSERT INTO pricing.fx_rates (date, usd_eur, source) VALUES ('2026-12-10', 0.9, 'published')
       ON CONFLICT DO NOTHING`,
    );
    const subscription = (
      await pool.query("SELECT id FROM pricing.subscriptions ORDER BY id LIMIT 1")
    ).rows[0] as { id: string };
    await pool.query(
      `INSERT INTO valuation.valuations (usage_event_id, subscription_id, units, unit, cost_usd,
         units_method, fx_rate_date, valued_at)
       VALUES ($1, $2, 1, 'usd', 1, 'calculated', '2026-12-10', now())`,
      [linked, subscription.id],
    );
    const { rows } = await pool.query(
      `SELECT attribution_status, charge_code_id, project_id, client_id, work_item_id, cost_eur
       FROM reporting.v_event_costs WHERE usage_event_id = $1`,
      [linked],
    );
    expect(rows[0]).toEqual({
      attribution_status: "resolved",
      charge_code_id: T.t56,
      project_id: project,
      client_id: INTERNAL,
      work_item_id: W.i56,
      cost_eur: "0.900000",
    });
  });
});
