// Aceptación de P2.4a1 con Postgres real: el día de «Horas» (líneas por tarea, grupos «Sin tarea»,
// horas sugeridas y aviso de jornada), asignar y deshacer, editar minutos, confirmar con versión
// (F034) y sin nada «Sin tarea», usos tardíos en un día confirmado (F037), reabrir conservando los
// minutos editados, el contexto activo (F070), el selector, la lista de días, el calendario y el
// contexto de la statusline (`GET /me/context`, P2.5).
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createReportingModule } from "../../src/modules/reporting/index.ts";
import { postgresAuditRecorder } from "../../src/shared/audit/postgres.ts";
import { loadWorkCalendar } from "../../src/shared/config/work-calendar.ts";
import { createDatabase, type Database } from "../../src/shared/db/client.ts";
import { type Clock, type Id, newId, periodOf } from "../../src/shared/kernel/index.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";
import { testTimesheetsModule } from "../support/timesheets.ts";

let testDb: TestDb | undefined;
let pool: pg.Pool;
let db: Database;

const INTERNAL = "01938000-0000-7000-8000-000000000100";
const DAY = "2026-12-10";

beforeAll(async () => {
  testDb = await startTestDb();
  pool = testDb.pool;
  db = createDatabase(pool);
}, 120_000);

afterAll(async () => {
  await stopTestDb(testDb);
});

/**
 * Número de mundo: las tareas de Redmine (`external_refs`), los repositorios y la búsqueda de
 * issues por número son de toda la base; cada mundo usa los suyos.
 */
let worlds = 0;

/**
 * Un mundo propio para cada test: persona, dispositivo, proyecto, repositorio, tareas e issues
 * con números propios y su reloj. Con `day`, los usos del jueves 10 ya imputados y las horas que
 * la persona tiene en Redmine ese día.
 */
const world = async ({ day = true }: { day?: boolean } = {}) => {
  const k = ++worlds;
  const clockRef = { now: new Date("2026-12-14T09:00:00Z") };
  const clock: Clock = { now: () => new Date(clockRef.now) };
  const person = randomUUID() as Id<"Person">;
  const device = randomUUID();
  const session = randomUUID();
  const project = randomUUID();
  const repo = randomUUID();
  const REPO = `github.com/hiberus/picking-${k}`;
  // Números de tarea (Redmine) e issue (GitHub) del mundo.
  const N = {
    t56: String(k * 10_000 + 4902),
    t9: String(k * 10_000 + 4797),
    t70: String(k * 10_000 + 4800),
    i56: k * 1000 + 56,
    i60: k * 1000 + 60,
  };
  const T = { t56: "", t9: "", t70: "" };
  const W = { i56: "", i60: "" };
  const E = {} as Record<"l1" | "l2" | "m1" | "m2" | "d1", string>;

  const { timesheets, attribution } = testTimesheetsModule({
    db,
    audit: postgresAuditRecorder(db, clock),
    clock,
    deviceOwned: async (_p, d) => d === device,
  });
  const app = new Hono();
  app.use(async (c, next) => {
    c.set("current" as never, { person: { id: person }, roles: ["user"] } as never);
    await next();
  });
  app.route("/v1/me/timesheets", timesheets.routes.timesheets as never);
  app.route("/v1/me/assign-targets", timesheets.routes.assignTargets as never);
  app.route("/v1/me/active-context", timesheets.routes.activeContext as never);
  app.route("/v1/work-calendar", timesheets.routes.workCalendar as never);
  const calendar = loadWorkCalendar();
  if (!calendar.ok) throw new Error(calendar.error.issues.join("\n"));
  const reporting = createReportingModule({
    db,
    calendar: calendar.value,
    clock,
    personExists: async () => true,
    pendingDays: (p) => timesheets.pendingDays(p),
    targetOf: (p, q) => timesheets.currentTarget(p, q),
  });
  app.route("/v1/me/context", reporting.routes.context as never);

  const addChargeCode = async (name: string, number: string, assignee: string | null = null) => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO catalog.charge_codes (id, project_id, name, status, assignee_external_user, synced_at)
       VALUES ($1, $2, $3, 'open', $4, now())`,
      [id, project, name, assignee],
    );
    await pool.query(
      `INSERT INTO catalog.external_refs (id, entity_type, entity_id, system, kind, external_id)
       VALUES ($1, 'charge_code', $2, 'redmine', 'issue', $3)`,
      [randomUUID(), id, number],
    );
    return id;
  };
  const addWorkItem = async (number: number, chargeCodeId: string | null) => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO catalog.work_items (id, repository_id, number, title, state, charge_code_id, updated_at)
       VALUES ($1, $2, $3, $4, 'open', $5, now())`,
      [id, repo, number, `Issue ${number}`, chargeCodeId],
    );
    return id;
  };
  const addEvent = async (e: {
    at: string;
    repo?: string | null;
    branch?: string | null;
    path?: string | null;
    tool?: string;
  }) => {
    const id = newId<"UsageEvent">();
    const at = new Date(e.at);
    await pool.query(
      `INSERT INTO usage.usage_events (id, event_id, person_id, device_id, session_id, tool_kind,
         provider_raw, model_raw, occurred_at, period, tok_input, tok_output, tok_cache_read,
         tok_cache_write_5m, tok_cache_write_1h, tok_reasoning, speed, parser_rev, estimated,
         ingested_at, ctx_repo, ctx_branch, ctx_path)
       VALUES ($1, $2, $3, $4, $5, $6, 'anthropic', 'claude-sonnet-5-5', $7, $8,
         1, 1, 0, 0, 0, 0, 'standard', 1, false, now(), $9, $10, $11)`,
      [
        id,
        `evt-${id}`,
        person,
        device,
        session,
        e.tool ?? "claude_code",
        at,
        periodOf(at),
        e.repo === undefined ? REPO : e.repo,
        e.branch ?? null,
        e.path ?? null,
      ],
    );
    return id;
  };
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
    });
    const text = await res.text();
    // biome-ignore lint/suspicious/noExplicitAny: respuestas JSON del test
    return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
  };
  const getDay = async (d = DAY): Promise<DayJson> =>
    (await call("GET", `/v1/me/timesheets/${d}`)).body;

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
    `INSERT INTO catalog.project_members (project_id, external_user, person_id, synced_at)
     VALUES ($1, '17', $2, now())`,
    [project, person],
  );
  await pool.query("INSERT INTO catalog.repositories (id, canonical) VALUES ($1, $2)", [
    repo,
    REPO,
  ]);
  T.t56 = await addChargeCode("Diseño de la SPA", N.t56);
  T.t9 = await addChargeCode("Reuniones", N.t9, "17");
  T.t70 = await addChargeCode("Soporte", N.t70);
  W.i56 = await addWorkItem(N.i56, T.t56);
  W.i60 = await addWorkItem(N.i60, null);
  await pool.query(
    `INSERT INTO catalog.work_item_branches (work_item_id, repository_id, branch)
     VALUES ($1, $2, 'pantalla-login')`,
    [W.i56, repo],
  );
  if (day) {
    // Jueves 10 de diciembre (hora de Madrid = UTC + 1).
    E.l1 = await addEvent({ at: "2026-12-10T09:00:00Z", branch: "pantalla-login" });
    E.l2 = await addEvent({ at: "2026-12-10T09:10:00Z", branch: "pantalla-login" });
    E.m1 = await addEvent({ at: "2026-12-10T09:20:00Z", branch: "main" });
    E.m2 = await addEvent({ at: "2026-12-10T09:25:00Z", branch: "main" });
    E.d1 = await addEvent({
      at: "2026-12-10T14:00:00Z",
      repo: null,
      path: "Descargas",
      tool: "opencode",
    });
    // Horas que la persona ya tiene en Redmine ese día, fuera de Forge.
    await pool.query(
      `INSERT INTO catalog.project_time_entries (external_id, project_id, person_id, external_user, day, hours, synced_at)
       VALUES ($1, $2, $3, '17', $4, 2.5, now())`,
      [`te-${k}`, project, person, DAY],
    );
    await attribution.sweep();
  }
  return {
    clockRef,
    person,
    device,
    REPO,
    MAIN: `branch|${REPO}|main`,
    N,
    T,
    W,
    E,
    timesheets,
    attribution,
    addEvent,
    call,
    getDay,
  };
};
type World = Awaited<ReturnType<typeof world>>;

// biome-ignore lint/suspicious/noExplicitAny: vista JSON del día
type DayJson = any;
const lineOf = (d: DayJson, chargeCodeId: string) =>
  // biome-ignore lint/suspicious/noExplicitAny: vista JSON del día
  d.lines.find((l: any) => l.chargeCode?.id === chargeCodeId);
const groupOf = (d: DayJson, key: string) =>
  // biome-ignore lint/suspicious/noExplicitAny: vista JSON del día
  d.unassigned.groups.find((g: any) => g.key === key);

const DOWNLOADS = "folder|Descargas";

const ok = (r: { status: number }) => {
  if (r.status >= 300) throw new Error(`preparación: ${r.status}`);
};
/** «Descargas» a la issue #60 (sin tarea) y después los tres usos sin tarea a «Reuniones». */
const allToMeetings = async (w: World) => {
  ok(
    await w.call("POST", `/v1/me/timesheets/${DAY}/assign`, {
      groupKey: DOWNLOADS,
      workItemId: w.W.i60,
    }),
  );
  ok(
    await w.call("POST", `/v1/me/timesheets/${DAY}/assign`, {
      usageEventIds: [w.E.m1, w.E.m2, w.E.d1],
      chargeCodeId: w.T.t9,
    }),
  );
};
/** Todo asignado, «Reuniones» a 45 min y el día confirmado. */
const confirmedDay = async (w: World) => {
  await allToMeetings(w);
  const d = await w.getDay();
  ok(
    await w.call("PATCH", `/v1/me/timesheets/${DAY}/lines/${lineOf(d, w.T.t9).id}`, {
      version: d.version,
      minutes: 45,
    }),
  );
  ok(
    await w.call("POST", `/v1/me/timesheets/${DAY}/confirm`, {
      version: (await w.getDay()).version,
    }),
  );
};
/** La #56 pasa a «Soporte» y se recalcula (D70). */
const moveIssue56 = async (w: World) => {
  await pool.query("UPDATE catalog.work_items SET charge_code_id = $1 WHERE id = $2", [
    w.T.t70,
    w.W.i56,
  ]);
  await w.attribution.recompute({ kind: "work_items", ids: [w.W.i56 as never] });
};
/** Un uso tardío en «main» el día 10, imputado el lunes 14. */
const lateUse = async (w: World) => {
  w.clockRef.now = new Date("2026-12-14T09:05:00Z");
  await w.addEvent({ at: "2026-12-10T16:00:00Z", branch: "main" });
  await w.attribution.sweep();
};

describe("el día en «Horas»", () => {
  it("una línea por tarea, grupos «Sin tarea» del día y horas sugeridas", async () => {
    const { N, T, MAIN, getDay } = await world();
    const d = await getDay();
    expect(d).toMatchObject({ day: DAY, status: "open", uses: 5, periodClosed: false });
    expect(d.lines).toHaveLength(1);
    const line = lineOf(d, T.t56);
    expect(line).toMatchObject({
      chargeCode: { number: N.t56, name: "Diseño de la SPA", projectName: "Forge" },
      uses: 2,
      // Ventana 10:00–10:40 (40 min) a medias con el grupo «main», más 15 min en «Descargas»:
      // 55 min → 4 cuartos; el desempate por el mayor resto da el cuarto que sobra a la línea.
      minutesSuggested: 30,
      minutesFinal: null,
      minutes: 30,
    });
    expect(line.origins).toMatchObject([
      { source: "work_item", workItem: { number: N.i56 }, workItemSource: "branch", uses: 2 },
    ]);
    expect(d.unassigned.uses).toBe(3);
    expect(groupOf(d, MAIN)).toMatchObject({
      kind: "branch",
      branch: "main",
      uses: 2,
      tools: [{ toolKind: "claude_code", uses: 2 }],
    });
    expect(groupOf(d, DOWNLOADS)).toMatchObject({
      kind: "folder",
      path: "Descargas",
      uses: 1,
      tools: [{ toolKind: "opencode", uses: 1 }],
    });
    // Jueves: 8,5 h de jornada; 2,5 h ya en Redmine y 0,5 h en las líneas.
    expect(d.workday).toEqual({
      kind: "regular",
      hours: 8.5,
      trackerHours: 2.5,
      linesMinutes: 30,
      remainingMinutes: 330,
    });
    expect(d.version).toMatch(/^[0-9a-f]{16}\.[0-9a-f]{16}$/);
  });

  it("no se puede confirmar con usos «Sin tarea», ni con otra versión", async () => {
    const { call, getDay } = await world();
    const d = await getDay();
    expect(
      (await call("POST", `/v1/me/timesheets/${DAY}/confirm`, { version: d.version })).status,
    ).toBe(409);
    const stale = await call("POST", `/v1/me/timesheets/${DAY}/confirm`, { version: "x.y" });
    expect(stale).toMatchObject({ status: 409, body: { title: "El día ha cambiado" } });
  });

  it("asignar el grupo a una tarea crea su línea; a una issue sin tarea, sigue «Sin tarea»", async () => {
    const { N, T, W, E, MAIN, call } = await world();
    let r = await call("POST", `/v1/me/timesheets/${DAY}/assign`, {
      groupKey: MAIN,
      chargeCodeId: T.t9,
    });
    expect(r.status).toBe(200);
    expect(groupOf(r.body, MAIN)).toBeUndefined();
    expect(lineOf(r.body, T.t9)).toMatchObject({
      uses: 2,
      origins: [{ source: "manual", manualUsageEventIds: expect.arrayContaining([E.m1, E.m2]) }],
    });
    r = await call("POST", `/v1/me/timesheets/${DAY}/assign`, {
      groupKey: DOWNLOADS,
      workItemId: W.i60,
    });
    expect(groupOf(r.body, DOWNLOADS)).toMatchObject({
      uses: 1,
      workItems: [{ number: N.i60, chargeCodeId: null }],
    });
    const unknown = await call("POST", `/v1/me/timesheets/${DAY}/assign`, {
      groupKey: "branch|otro|repo",
      chargeCodeId: T.t9,
    });
    expect(unknown.status).toBe(404);
  });

  it("deshacer una asignación devuelve los usos a su rama (F072)", async () => {
    const { T, E, MAIN, call, getDay } = await world();
    ok(
      await call("POST", `/v1/me/timesheets/${DAY}/assign`, { groupKey: MAIN, chargeCodeId: T.t9 }),
    );
    const d = await getDay();
    let r = await call("DELETE", `/v1/me/timesheets/${DAY}/assign`, {
      lineId: lineOf(d, T.t9).id,
    });
    expect(r.status).toBe(200);
    expect(lineOf(r.body, T.t9)).toBeUndefined();
    expect(groupOf(r.body, MAIN)).toMatchObject({ uses: 2 });
    r = await call("POST", `/v1/me/timesheets/${DAY}/assign`, {
      usageEventIds: [E.m1, E.m2, E.d1],
      chargeCodeId: T.t9,
    });
    expect(r.body.unassigned.uses).toBe(0);
    expect(lineOf(r.body, T.t9).uses).toBe(3);
  });

  it("editar minutos exige la versión y múltiplos de 15", async () => {
    const w = await world();
    const { T, call, getDay } = w;
    await allToMeetings(w);
    const d = await getDay();
    const t9 = lineOf(d, T.t9);
    const path = `/v1/me/timesheets/${DAY}/lines/${t9.id}`;
    expect((await call("PATCH", path, { version: d.version, minutes: 50 })).status).toBe(400);
    expect((await call("PATCH", path, { version: "x.y", minutes: 45 })).status).toBe(409);
    const r = await call("PATCH", path, { version: d.version, minutes: 45 });
    expect(r.status).toBe(200);
    expect(lineOf(r.body, T.t9)).toMatchObject({ minutesFinal: 45, minutes: 45 });
    expect(r.body.version).not.toBe(d.version);
  });

  it("confirmar congela el día; un recálculo no lo mueve", async () => {
    const w = await world();
    const { T, W, E, attribution, call, getDay } = w;
    await allToMeetings(w);
    const d = await getDay();
    const r = await call("POST", `/v1/me/timesheets/${DAY}/confirm`, { version: d.version });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "confirmed", newSinceConfirm: { uses: 0 } });
    const frozen = await pool.query(
      `SELECT count(*)::int AS n FROM attribution.attributions
       WHERE usage_event_id = ANY($1::uuid[]) AND frozen_at IS NOT NULL`,
      [[E.l1, E.l2, E.m1, E.m2, E.d1]],
    );
    expect(frozen.rows[0].n).toBe(5);
    // La issue #56 cambia de tarea: el día confirmado no se mueve (D70).
    await pool.query("UPDATE catalog.work_items SET charge_code_id = $1 WHERE id = $2", [
      T.t70,
      W.i56,
    ]);
    await attribution.recompute({ kind: "work_items", ids: [W.i56 as never] });
    const after = await getDay();
    expect(lineOf(after, T.t56)).toBeDefined();
    expect(lineOf(after, T.t70)).toBeUndefined();
    // Confirmar otra vez no hace nada.
    expect(
      (await call("POST", `/v1/me/timesheets/${DAY}/confirm`, { version: "x.y" })).status,
    ).toBe(200);
  });

  it("un uso tardío en un día confirmado no cambia sus horas (F037)", async () => {
    const w = await world();
    const { T, E, call, getDay } = w;
    await confirmedDay(w);
    await moveIssue56(w);
    const before = await getDay();
    await lateUse(w);
    const d = await getDay();
    expect(d.newSinceConfirm).toEqual({ uses: 1, unresolved: 1 });
    expect(d.lines).toEqual(before.lines);
    expect(d.unassigned.uses).toBe(0);
    // Editar o asignar en un día confirmado: hay que reabrir.
    const t9 = lineOf(d, T.t9);
    expect(
      (
        await call("PATCH", `/v1/me/timesheets/${DAY}/lines/${t9.id}`, {
          version: d.version,
          minutes: 30,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await call("POST", `/v1/me/timesheets/${DAY}/assign`, {
          usageEventIds: [E.m1],
          chargeCodeId: T.t56,
        })
      ).body,
    ).toMatchObject({ status: 409, title: "Día confirmado" });
  });

  it("reabrir recalcula y conserva los minutos editados de las tareas que siguen", async () => {
    const w = await world();
    const { person, T, MAIN, call } = w;
    await confirmedDay(w);
    await moveIssue56(w);
    await lateUse(w);
    const r = await call("POST", `/v1/me/timesheets/${DAY}/reopen`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "open", confirmedAt: null });
    // La #56 ya apunta a la tarea nueva y el uso tardío entra en «Sin tarea».
    expect(lineOf(r.body, T.t56)).toBeUndefined();
    expect(lineOf(r.body, T.t70)).toMatchObject({ uses: 2 });
    expect(lineOf(r.body, T.t9)).toMatchObject({ minutesFinal: 45 });
    expect(groupOf(r.body, MAIN)).toMatchObject({ uses: 1 });
    const confirmed = await pool.query(
      "SELECT count(*)::int AS n FROM attribution.confirmed_days WHERE person_id = $1",
      [person],
    );
    expect(confirmed.rows[0].n).toBe(0);
  });
});

describe("lista de días y contador del menú", () => {
  it("estado de cada día del rango", async () => {
    const w = await world();
    const { call } = w;
    await allToMeetings(w);
    await lateUse(w);
    const r = await call("GET", "/v1/me/timesheets?from=2026-12-07&to=2026-12-13");
    expect(r.status).toBe(200);
    expect(r.body.days).toHaveLength(7);
    expect(r.body.days[3]).toMatchObject({
      day: DAY,
      status: "open",
      uses: 6,
      unresolved: 1,
      workHours: 8.5,
    });
    expect(r.body.days[0]).toMatchObject({ day: "2026-12-07", status: "empty", uses: 0 });
    expect((await call("GET", "/v1/me/timesheets?from=2026-12-07&to=2026-01-01")).status).toBe(400);
  });

  it("cuenta los días pasados con actividad sin confirmar", async () => {
    const { person, timesheets, addEvent } = await world();
    expect(await timesheets.unconfirmedDays(person)).toBe(1);
    // Hoy no cuenta: aún no ha terminado.
    await addEvent({ at: "2026-12-14T08:00:00Z", branch: "main" });
    expect(await timesheets.unconfirmedDays(person)).toBe(1);
  });
});

describe("contexto activo (forge use)", () => {
  it("sin until dura hasta el final del día; uno nuevo cierra el anterior (F070)", async () => {
    const { clockRef, person, device, T, W, call } = await world({ day: false });
    let r = await call("POST", "/v1/me/active-context", { chargeCodeId: T.t9 });
    expect(r).toMatchObject({ status: 201, body: { until: "2026-12-14T23:00:00.000Z" } });
    clockRef.now = new Date("2026-12-14T09:30:00Z");
    r = await call("POST", "/v1/me/active-context", { workItemId: W.i60, deviceId: device });
    expect(r.status).toBe(201);
    const rows = await pool.query(
      "SELECT ends_at FROM attribution.active_contexts WHERE person_id = $1 ORDER BY starts_at",
      [person],
    );
    expect(rows.rows.map((x) => x.ends_at.toISOString())).toEqual([
      "2026-12-14T09:30:00.000Z",
      "2026-12-14T23:00:00.000Z",
    ]);
    expect(
      (await call("POST", "/v1/me/active-context", { chargeCodeId: T.t9, deviceId: randomUUID() }))
        .status,
    ).toBe(404);
    expect((await call("DELETE", "/v1/me/active-context")).status).toBe(204);
  });

  it("un uso dentro del contexto va a su tarea", async () => {
    const { T, attribution, call, addEvent } = await world({ day: false });
    await call("POST", "/v1/me/active-context", { chargeCodeId: T.t9 });
    const id = await addEvent({ at: "2026-12-14T09:40:00Z", branch: "main" });
    await attribution.sweep();
    const row = await pool.query(
      "SELECT source, charge_code_id FROM attribution.attributions WHERE usage_event_id = $1",
      [id],
    );
    expect(row.rows[0]).toEqual({ source: "active_context", charge_code_id: T.t9 });
  });
});

describe("selector de «Asignar»", () => {
  it("sin búsqueda: recientes primero y luego mis tareas asignadas", async () => {
    const w = await world();
    const { clockRef, T, W, attribution, call, addEvent } = w;
    // Usos del día 10 en «Reuniones» (con la #60), la #56 en «Soporte» y lo último, «Reuniones».
    await allToMeetings(w);
    await moveIssue56(w);
    await call("POST", "/v1/me/active-context", { chargeCodeId: T.t9 });
    await addEvent({ at: "2026-12-14T09:40:00Z", branch: "main" });
    await attribution.sweep();
    clockRef.now = new Date("2026-12-14T10:00:00Z");
    const r = await call("GET", "/v1/me/assign-targets");
    expect(r.status).toBe(200);
    // biome-ignore lint/suspicious/noExplicitAny: respuesta JSON
    const recentIds = r.body.recent.map((t: any) => t.id);
    expect(recentIds[0]).toBe(T.t9);
    expect(recentIds).toEqual(expect.arrayContaining([T.t70, W.i56, W.i60]));
    // La #4797 es mía, pero ya sale en recientes.
    expect(r.body.assigned).toEqual([]);
  });

  it("busca por número o texto tareas de mis proyectos e issues", async () => {
    const { N, T, W, call } = await world({ day: false });
    let r = await call("GET", `/v1/me/assign-targets?q=%23${N.t56}`);
    expect(r.body.results).toMatchObject([{ kind: "charge_code", id: T.t56, number: N.t56 }]);
    r = await call("GET", `/v1/me/assign-targets?q=${N.i60}`);
    expect(r.body.results).toMatchObject([
      { kind: "work_item", id: W.i60, number: N.i60, chargeCode: null },
    ]);
    r = await call("GET", "/v1/me/assign-targets?q=reuni");
    expect(r.body.results).toMatchObject([{ kind: "charge_code", id: T.t9 }]);
  });
});

describe("calendario laboral", () => {
  it("GET /v1/work-calendar?year=2026", async () => {
    const { call } = await world({ day: false });
    const r = await call("GET", "/v1/work-calendar?year=2026");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ year: 2026, covered: true, hours: 1976 });
    expect(r.body.days).toHaveLength(365);
    // biome-ignore lint/suspicious/noExplicitAny: respuesta JSON
    expect(r.body.days.find((d: any) => d.day === "2026-10-13")).toEqual({
      day: "2026-10-13",
      hours: 7,
      kind: "reduced",
    });
    expect((await call("GET", "/v1/work-calendar?year=abc")).status).toBe(400);
  });
});

describe("contexto para la statusline (GET /me/context)", () => {
  const ctx = async (w: World, query: string) => w.call("GET", `/v1/me/context${query}`);

  it("con un contexto activo, su tarea gana a la rama", async () => {
    const w = await world();
    const { clockRef, device, REPO, N, T, W, call } = w;
    clockRef.now = new Date("2026-12-14T11:00:00Z");
    await call("POST", "/v1/me/active-context", { chargeCodeId: T.t9 });
    const r = await ctx(w, `?repo=${REPO}&branch=pantalla-login&deviceId=${device}`);
    expect(r.status).toBe(200);
    expect(r.body.target).toEqual({
      status: "resolved",
      source: "active_context",
      chargeCode: {
        id: T.t9,
        number: N.t9,
        name: "Reuniones",
        projectName: "Forge",
        clientName: expect.any(String),
      },
      workItem: {
        id: W.i56,
        repository: REPO,
        number: N.i56,
        title: `Issue ${N.i56}`,
      },
      workItemSource: "branch",
    });
    expect(r.body).toMatchObject({
      today: "2026-12-14",
      todayEur: expect.stringMatching(/^\d+\.\d{6}$/),
      month: { period: "2026-12", totalEur: expect.stringMatching(/^\d+\.\d{6}$/) },
      close: null,
    });
    expect(Array.isArray(r.body.unconfirmed)).toBe(true);
    await call("DELETE", "/v1/me/active-context");
  });

  it("sin contexto activo: la issue de la rama y su tarea", async () => {
    const w = await world({ day: false });
    const r = await ctx(w, `?repo=${w.REPO}&branch=pantalla-login`);
    expect(r.body.target).toMatchObject({
      status: "resolved",
      source: "work_item",
      chargeCode: { id: w.T.t56 },
      workItem: { number: w.N.i56 },
    });
  });

  it("issue por el número de la rama sin tarea, o nada: «sin tarea»", async () => {
    const w = await world({ day: false });
    const { REPO, N, W } = w;
    let r = await ctx(w, `?repo=${REPO}&branch=feat/${N.i60}-filtros`);
    expect(r.body.target).toEqual({
      status: "unresolved",
      source: null,
      chargeCode: null,
      workItem: {
        id: W.i60,
        repository: REPO,
        number: N.i60,
        title: `Issue ${N.i60}`,
      },
      workItemSource: "branch",
    });
    r = await ctx(w, "");
    expect(r.body.target).toEqual({
      status: "unresolved",
      source: null,
      chargeCode: null,
      workItem: null,
      workItemSource: null,
    });
  });

  it("un contexto activo de otro dispositivo no cuenta", async () => {
    const w = await world({ day: false });
    const { device, T, call } = w;
    await call("POST", "/v1/me/active-context", { chargeCodeId: T.t9, deviceId: device });
    expect((await ctx(w, `?deviceId=${device}`)).body.target.chargeCode?.id).toBe(T.t9);
    expect((await ctx(w, `?deviceId=${randomUUID()}`)).body.target.status).toBe("unresolved");
    await call("DELETE", "/v1/me/active-context");
  });

  it("desde el día 25, la cuenta atrás al cierre; deviceId no válido → 400", async () => {
    const w = await world({ day: false });
    w.clockRef.now = new Date("2026-12-28T10:00:00Z");
    const r = await ctx(w, "");
    expect(r.body.close).toMatchObject({ period: "2026-12", daysLeft: expect.any(Number) });
    expect(r.body.close.daysLeft).toBeGreaterThan(0);
    expect((await ctx(w, "?deviceId=no")).status).toBe(400);
  });
});
