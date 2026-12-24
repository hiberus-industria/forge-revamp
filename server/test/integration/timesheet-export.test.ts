// Aceptación de P2.4a2 con Postgres real y un Redmine falso detrás del `TimeEntrySink`: una entrada
// por tarea-día, confirmar dos veces no duplica, un POST sin respuesta + reintento no duplica
// (reconciliación por la marca `[Forge]`), reabrir y cambiar horas corrige solo las entradas de
// Forge, la clave inválida no envía nada y al guardar otra se envían las pendientes (D70, D160).
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { redmineTimeEntrySink } from "../../src/integrations/redmine/client.ts";
import type { PersonDayRef } from "../../src/modules/timesheets/index.ts";
import { postgresAuditRecorder } from "../../src/shared/audit/postgres.ts";
import { createDatabase, type Database } from "../../src/shared/db/client.ts";
import { type Clock, type Day, type Id, newId, periodOf } from "../../src/shared/kernel/index.ts";
import { ANA_KEY, fakeRedmineFetch, fakeRedmineState } from "../support/fake-redmine.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";
import { testTimesheetsModule } from "../support/timesheets.ts";

let testDb: TestDb | undefined;
let pool: pg.Pool;
let db: Database;

const clock: Clock = { now: () => new Date("2026-12-14T09:00:00Z") };
const INTERNAL = "01938000-0000-7000-8000-000000000100";
const D = {
  main: "2026-12-10" as Day,
  lost: "2026-12-09" as Day,
  key: "2026-12-08" as Day,
  rejected: "2026-12-07" as Day,
};

beforeAll(async () => {
  testDb = await startTestDb();
  pool = testDb.pool;
  db = createDatabase(pool);
}, 120_000);

afterAll(async () => {
  await stopTestDb(testDb);
});

/** Número de mundo: las tareas de Redmine (`external_refs`) son únicas en toda la base. */
let worlds = 0;

/**
 * Un mundo propio para cada test: persona, dispositivo, proyecto, repositorio, tareas de Redmine
 * con números propios, un Redmine falso y los usos de los cuatro días ya imputados.
 */
const world = async () => {
  const k = ++worlds;
  const person = randomUUID() as Id<"Person">;
  const device = randomUUID();
  const session = randomUUID();
  const project = randomUUID();
  const repo = randomUUID();
  const repoName = `github.com/hiberus/picking-${k}`;
  // Tareas de Redmine propias del mundo (en el Redmine falso, del proyecto 412 de los fixtures).
  const N = { login: 100_000 + k * 100 + 21, reports: 100_000 + k * 100 + 60 };
  const T = { login: "", reports: "" };
  /** La clave de la persona tal como la ve identity: `null` sin clave o tras un 401. */
  const keyRef: { key: string | null } = { key: ANA_KEY };
  const invalidated: string[] = [];
  const requested: PersonDayRef[] = [];

  const redmine = fakeRedmineState();
  // Sin la entrada [Forge] de los fixtures: cada caso crea las suyas.
  redmine.entries = redmine.entries.filter((e) => e.id !== 88001);
  redmine.issues.set(N.login, {
    id: N.login,
    project: { id: 412 },
    status: { id: 2, is_closed: false },
    subject: "Login",
  });
  redmine.issues.set(N.reports, {
    id: N.reports,
    project: { id: 412 },
    status: { id: 2, is_closed: false },
    subject: "Informes",
  });
  const { timesheets, attribution } = testTimesheetsModule({
    db,
    audit: postgresAuditRecorder(db, clock),
    clock,
    exportRequested: (ref) => requested.push(ref),
    sink: redmineTimeEntrySink({
      baseUrl: "https://redmine.test",
      fetch: fakeRedmineFetch(redmine),
      sleep: async () => {},
    }),
    keys: {
      keyOf: async () => keyRef.key,
      markInvalid: async (p) => {
        invalidated.push(p);
        keyRef.key = null;
      },
    },
  });
  const app = new Hono();
  app.use(async (c, next) => {
    c.set("current" as never, { person: { id: person }, roles: ["user"] } as never);
    await next();
  });
  app.route("/v1/me/timesheets", timesheets.routes.timesheets as never);

  const addChargeCode = async (name: string, number: number) => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO catalog.charge_codes (id, project_id, name, status, synced_at)
       VALUES ($1, $2, $3, 'open', now())`,
      [id, project, name],
    );
    await pool.query(
      `INSERT INTO catalog.external_refs (id, entity_type, entity_id, system, kind, external_id)
       VALUES ($1, 'charge_code', $2, 'redmine', 'issue', $3)`,
      [randomUUID(), id, String(number)],
    );
    return id;
  };
  const addWorkItem = async (number: number, chargeCodeId: string, branch: string) => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO catalog.work_items (id, repository_id, number, title, state, charge_code_id, updated_at)
       VALUES ($1, $2, $3, $4, 'open', $5, now())`,
      [id, repo, number, `Issue ${number}`, chargeCodeId],
    );
    await pool.query(
      `INSERT INTO catalog.work_item_branches (work_item_id, repository_id, branch) VALUES ($1, $2, $3)`,
      [id, repo, branch],
    );
  };
  const addEvent = async (at: string, branch: string) => {
    const id = newId<"UsageEvent">();
    const when = new Date(at);
    await pool.query(
      `INSERT INTO usage.usage_events (id, event_id, person_id, device_id, session_id, tool_kind,
         provider_raw, model_raw, occurred_at, period, tok_input, tok_output, tok_cache_read,
         tok_cache_write_5m, tok_cache_write_1h, tok_reasoning, speed, parser_rev, estimated,
         ingested_at, ctx_repo, ctx_branch)
       VALUES ($1, $2, $3, $4, $5, 'claude_code', 'anthropic', 'claude-sonnet-5-5', $6, $7,
         1, 1, 0, 0, 0, 0, 'standard', 1, false, now(), $8, $9)`,
      [id, `evt-${id}`, person, device, session, when, periodOf(when), repoName, branch],
    );
  };

  await pool.query(
    `INSERT INTO usage.sessions (id, device_id, tool_kind, external_id, started_at, last_event_at)
     VALUES ($1, $2, 'claude_code', 's1', now(), now())`,
    [session, device],
  );
  await pool.query("INSERT INTO catalog.projects (id, client_id, name) VALUES ($1, $2, 'Forge')", [
    project,
    INTERNAL,
  ]);
  await pool.query("INSERT INTO catalog.repositories (id, canonical) VALUES ($1, $2)", [
    repo,
    repoName,
  ]);
  T.login = await addChargeCode("Login", N.login);
  T.reports = await addChargeCode("Informes", N.reports);
  // Dos issues con la misma tarea y una con otra.
  await addWorkItem(56, T.login, "pantalla-login");
  await addWorkItem(57, T.login, "exportar-csv");
  await addWorkItem(60, T.reports, "informes");
  for (const day of Object.values(D)) {
    await addEvent(`${day}T09:00:00Z`, "pantalla-login");
    await addEvent(`${day}T09:20:00Z`, "exportar-csv");
    await addEvent(`${day}T10:00:00Z`, "informes");
  }
  // Una entrada que Ana creó a mano en Redmine ese día: Forge nunca la toca.
  redmine.entries.push({
    id: 70001,
    project: { id: 412 },
    issue: { id: N.login },
    user: { id: 57 },
    hours: 1,
    comments: "Reunión con el cliente",
    spent_on: D.main,
  });
  await attribution.sweep();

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
  const getDay = async (day: Day): Promise<DayJson> =>
    (await call("GET", `/v1/me/timesheets/${day}`)).body;
  const confirm = async (day: Day) => {
    const d = await getDay(day);
    return call("POST", `/v1/me/timesheets/${day}/confirm`, { version: d.version });
  };
  /** Entradas de Ana en el Redmine falso ese día, como `{ issue: hours }` y con su comentario. */
  const entriesOn = (day: Day) =>
    redmine.entries
      .filter((e) => e.spent_on === day && (e.user as { id: number }).id === 57)
      .map((e) => ({
        id: e.id,
        issue: (e.issue as { id: number } | undefined)?.id,
        hours: e.hours,
        comments: String(e.comments ?? ""),
      }))
      .sort((a, b) => (a.issue ?? 0) - (b.issue ?? 0) || a.id - b.id);
  const exportRows = async (day: Day) =>
    (
      await pool.query(
        `SELECT charge_code_id, hours::text, status, error_kind, external_id
         FROM timesheets.time_entry_exports WHERE person_id = $1 AND day = $2
         ORDER BY charge_code_id`,
        [person, day],
      )
    ).rows;

  /** Entradas de Redmine que la auditoría dice que Forge corrigió o borró. */
  const audited = async () =>
    (
      await pool.query(
        `SELECT action, entity_id, payload FROM shared.audit_log
         WHERE actor_person_id = $1 AND entity_type = 'time_entry' ORDER BY id`,
        [person],
      )
    ).rows;

  return {
    audited,
    person,
    project,
    N,
    T,
    keyRef,
    invalidated,
    requested,
    redmine,
    timesheets,
    app,
    call,
    getDay,
    confirm,
    entriesOn,
    exportRows,
  };
};
type World = Awaited<ReturnType<typeof world>>;

// biome-ignore lint/suspicious/noExplicitAny: vista JSON del día
type DayJson = any;
const lineOf = (d: DayJson, chargeCodeId: string) =>
  // biome-ignore lint/suspicious/noExplicitAny: vista JSON del día
  d.lines.find((l: any) => l.chargeCode?.id === chargeCodeId);

/** El día principal confirmado y enviado: la entrada manual y dos de Forge. */
const sentMain = async (w: World) => {
  if ((await w.confirm(D.main)).status !== 200) throw new Error("no confirma");
  const r = await w.timesheets.exportDay(w.person, D.main);
  if (r.kind !== "done") throw new Error(`no envía: ${r.kind}`);
};

/** Con el día abierto: 2 h a «Login» y 0 h a «Informes». */
const editMain = async (w: World) => {
  const d = await w.getDay(D.main);
  let r = await w.call("PATCH", `/v1/me/timesheets/${D.main}/lines/${lineOf(d, w.T.login).id}`, {
    version: d.version,
    minutes: 120,
  });
  r = await w.call("PATCH", `/v1/me/timesheets/${D.main}/lines/${lineOf(r.body, w.T.reports).id}`, {
    version: r.body.version,
    minutes: 0,
  });
  if (r.status !== 200) throw new Error("no edita");
};

/** Tras enviarlo: reabrir, cambiar las horas, reconfirmar y reenviar. */
const changedHoursMain = async (w: World) => {
  await sentMain(w);
  await w.call("POST", `/v1/me/timesheets/${D.main}/reopen`);
  await editMain(w);
  if ((await w.confirm(D.main)).status !== 200) throw new Error("no confirma");
  await w.timesheets.exportDay(w.person, D.main);
};

describe("confirmar y enviar", () => {
  it("dos issues con la misma tarea → una entrada; con tareas distintas → dos", async () => {
    const { person, N, T, requested, redmine, timesheets, getDay, confirm, entriesOn } =
      await world();
    expect((await confirm(D.main)).status).toBe(200);
    expect(requested).toEqual([{ personId: person, day: D.main }]);
    expect((await getDay(D.main)).export).toBe("pending");

    const r = await timesheets.exportDay(person, D.main);
    expect(r).toMatchObject({ kind: "done", sent: 2, failed: 0, rejected: 0 });
    const entries = entriesOn(D.main);
    expect(entries.map((e) => [e.issue, e.hours, e.comments])).toEqual([
      [N.login, 1, "Reunión con el cliente"],
      [N.login, 0.5, "[Forge] #56 Issue 56; #57 Issue 57"],
      [N.reports, 0.25, "[Forge] #60 Issue 60"],
    ]);
    // Sin actividad: la pone Redmine (D87).
    const posted = redmine.writes.filter((w) => w.method === "POST");
    expect(
      posted.every((w) => !Object.hasOwn((w.body?.time_entry ?? {}) as object, "activity_id")),
    ).toBe(true);

    const d = await getDay(D.main);
    expect(d.export).toBe("sent");
    expect(lineOf(d, T.login).export).toMatchObject({ status: "sent", errorKind: null });
    expect(await timesheets.hasSentEntries(person)).toBe(true);
    expect(await timesheets.lastSentAt(person)).toEqual(clock.now());
  });

  it("confirmar dos veces no duplica en Redmine", async () => {
    const w = await world();
    const { person, redmine, timesheets, confirm, entriesOn } = w;
    await sentMain(w);
    const writes = redmine.writes.length;
    expect((await confirm(D.main)).status).toBe(200);
    expect(await timesheets.exportDay(person, D.main)).toEqual({
      kind: "skipped",
      reason: "nothing",
    });
    expect(redmine.writes).toHaveLength(writes);
    expect(entriesOn(D.main)).toHaveLength(3);
  });

  it("el aviso de jornada no cuenta dos veces las entradas de Forge (F039)", async () => {
    const w = await world();
    const { person, project, getDay, entriesOn } = w;
    await sentMain(w);
    // La sincronización de Redmine trae al catálogo las entradas del día, también las de Forge.
    for (const e of entriesOn(D.main)) {
      await pool.query(
        `INSERT INTO catalog.project_time_entries (external_id, project_id, person_id, external_user, day, hours, synced_at)
         VALUES ($1, $2, $3, '57', $4, $5, now())`,
        [String(e.id), project, person, D.main, e.hours],
      );
    }
    const d = await getDay(D.main);
    expect(d.workday.trackerHours).toBe(1);
  });
});

describe("reconciliación (D70)", () => {
  it("un POST sin respuesta + reintento no duplica: adopta la entrada [Forge]", async () => {
    const { person, N, redmine, timesheets, getDay, confirm, entriesOn } = await world();
    expect((await confirm(D.lost)).status).toBe(200);
    redmine.lostResponses.set("POST /time_entries.json", 1);
    const first = await timesheets.exportDay(person, D.lost);
    expect(first).toMatchObject({ kind: "done", sent: 1, failed: 1 });
    expect((await getDay(D.lost)).export).toBe("retrying");
    expect(entriesOn(D.lost)).toHaveLength(2);

    // El cron recoge los fallidos transitorios.
    const pending = await timesheets.pendingExports({ includeRejected: false });
    expect(pending).toContainEqual({ personId: person, day: D.lost });
    const retry = await timesheets.exportDay(person, D.lost);
    expect(retry).toMatchObject({ kind: "done", sent: 1, failed: 0 });
    expect(entriesOn(D.lost).map((e) => e.issue)).toEqual([N.login, N.reports]);
    expect((await getDay(D.lost)).export).toBe("sent");
  });
});

describe("estado del envío del día (D160)", () => {
  it("con solo fallos pasajeros, `retrying`, sin contar en Horas; con algo rechazado, `failed`", async () => {
    const { person, N, T, redmine, timesheets, call, getDay, confirm, entriesOn } = await world();
    const listed = async () =>
      (await call("GET", `/v1/me/timesheets?from=${D.lost}&to=${D.lost}`)).body.days[0].export;
    redmine.rejectIssues.add(N.reports);
    redmine.lostResponses.set("POST /time_entries.json", 2);
    expect((await confirm(D.lost)).status).toBe(200);
    const unconfirmed = await timesheets.unconfirmedDays(person);
    expect(await timesheets.exportDay(person, D.lost)).toMatchObject({ kind: "done", failed: 2 });
    expect((await getDay(D.lost)).export).toBe("retrying");
    expect(await listed()).toBe("retrying");
    expect((await timesheets.pendingDays(person)).rejected).toEqual([]);
    expect(await timesheets.unconfirmedDays(person)).toBe(unconfirmed);

    // Al repetir, una sigue sin respuesta y la otra la rechaza Redmine.
    redmine.lostResponses.set(`PUT /time_entries/${entriesOn(D.lost)[0]?.id}.json`, 1);
    expect(await timesheets.exportDay(person, D.lost)).toMatchObject({ failed: 1, rejected: 1 });
    const d = await getDay(D.lost);
    expect(lineOf(d, T.login).export).toMatchObject({ status: "failed", errorKind: "transient" });
    expect(lineOf(d, T.reports).export).toMatchObject({ status: "failed", errorKind: "rejected" });
    expect(d.export).toBe("failed");
    expect(await listed()).toBe("failed");
    expect(await timesheets.unconfirmedDays(person)).toBe(unconfirmed + 1);
  });
});

describe("reabrir y reconfirmar", () => {
  it("un día reabierto no se envía: lo enviado sigue hasta reconfirmar", async () => {
    const w = await world();
    const { person, timesheets, call, entriesOn } = w;
    await sentMain(w);
    expect((await call("POST", `/v1/me/timesheets/${D.main}/reopen`)).status).toBe(200);
    await pool.query(
      `UPDATE timesheets.time_entry_exports SET status = 'pending'
       WHERE person_id = $1 AND day = $2`,
      [person, D.main],
    );
    expect(await timesheets.exportDay(person, D.main)).toEqual({
      kind: "skipped",
      reason: "open",
    });
    expect(entriesOn(D.main)).toHaveLength(3);
  });

  it("cambiar horas actualiza la entrada de Forge, 0 h la borra y la manual no se toca", async () => {
    const w = await world();
    const { person, N, T, redmine, timesheets, call, getDay, confirm, entriesOn, exportRows } = w;
    await sentMain(w);
    expect((await call("POST", `/v1/me/timesheets/${D.main}/reopen`)).status).toBe(200);
    const d = await getDay(D.main);
    const login = lineOf(d, T.login);
    let r = await call("PATCH", `/v1/me/timesheets/${D.main}/lines/${login.id}`, {
      version: d.version,
      minutes: 120,
    });
    expect(r.status).toBe(200);
    const reports = lineOf(r.body, T.reports);
    r = await call("PATCH", `/v1/me/timesheets/${D.main}/lines/${reports.id}`, {
      version: r.body.version,
      minutes: 0,
    });
    expect(r.status).toBe(200);
    const before = entriesOn(D.main);
    expect((await confirm(D.main)).status).toBe(200);
    expect(await timesheets.exportDay(person, D.main)).toMatchObject({
      kind: "done",
      sent: 1,
      deleted: 1,
    });
    const after = entriesOn(D.main);
    expect(after.map((e) => [e.id, e.issue, e.hours])).toEqual([
      [70001, N.login, 1],
      [before[1]?.id, N.login, 2],
    ]);
    expect(
      redmine.writes
        .filter((w) => w.method === "PUT")
        .every((w) => !Object.hasOwn((w.body?.time_entry ?? {}) as object, "activity_id")),
    ).toBe(true);
    expect(await exportRows(D.main)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ charge_code_id: T.reports, hours: "0.00", status: "deleted" }),
        expect.objectContaining({ charge_code_id: T.login, hours: "2.00", status: "sent" }),
      ]),
    );
  });

  it("si la persona borró la entrada de Forge en Redmine, reconfirmar la crea de nuevo", async () => {
    const w = await world();
    const { person, N, redmine, timesheets, call, confirm, entriesOn } = w;
    await changedHoursMain(w);
    const forge = entriesOn(D.main).find((e) => e.comments.startsWith("[Forge]"));
    redmine.entries = redmine.entries.filter((e) => e.id !== forge?.id);
    await call("POST", `/v1/me/timesheets/${D.main}/reopen`);
    expect((await confirm(D.main)).status).toBe(200);
    expect(await timesheets.exportDay(person, D.main)).toMatchObject({ kind: "done", sent: 1 });
    const now = entriesOn(D.main);
    expect(now.map((e) => [e.issue, e.hours])).toEqual([
      [N.login, 1],
      [N.login, 2],
    ]);
    expect(now[1]?.id).not.toBe(forge?.id);
  });
});

describe("auditoría de lo que cambia en Redmine (D124)", () => {
  it("corregir y borrar quedan con su id y sus horas; crear y no hacer nada, no", async () => {
    const w = await world();
    const { person, N, T, timesheets, call, confirm, entriesOn, audited } = w;
    await sentMain(w);
    expect(await audited()).toEqual([]);
    const sent = entriesOn(D.main);
    const login = sent.find((e) => e.issue === N.login && e.id !== 70001);
    const reports = sent.find((e) => e.issue === N.reports);

    // Reconfirmar sin cambios no toca Redmine.
    await call("POST", `/v1/me/timesheets/${D.main}/reopen`);
    expect((await confirm(D.main)).status).toBe(200);
    expect(await timesheets.exportDay(person, D.main)).toMatchObject({ unchanged: 2, sent: 0 });
    expect(await audited()).toEqual([]);

    await call("POST", `/v1/me/timesheets/${D.main}/reopen`);
    await editMain(w);
    expect((await confirm(D.main)).status).toBe(200);
    await timesheets.exportDay(person, D.main);
    const rows = await audited();
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        {
          action: "timesheets.update_entry",
          entity_id: String(login?.id),
          payload: {
            day: D.main,
            chargeCodeId: T.login,
            previousHours: 0.5,
            hours: 2,
            confirmed: true,
          },
        },
        {
          action: "timesheets.delete_entry",
          entity_id: String(reports?.id),
          payload: {
            day: D.main,
            chargeCodeId: T.reports,
            previousHours: 0.25,
            hours: 0,
            confirmed: true,
          },
        },
      ]),
    );
    expect(JSON.stringify(rows)).not.toContain(ANA_KEY);
  });

  it("si Redmine lo aplica pero no contesta, queda sin confirmar y el reintento no lo repite", async () => {
    const w = await world();
    const { person, N, redmine, timesheets, call, confirm, entriesOn, audited } = w;
    await sentMain(w);
    const sent = entriesOn(D.main).filter((e) => e.id !== 70001);
    const login = sent.find((e) => e.issue === N.login)?.id;
    const reports = sent.find((e) => e.issue === N.reports)?.id;
    await call("POST", `/v1/me/timesheets/${D.main}/reopen`);
    await editMain(w);
    redmine.lostResponses.set(`PUT /time_entries/${login}.json`, 1);
    redmine.lostResponses.set(`DELETE /time_entries/${reports}.json`, 1);
    expect((await confirm(D.main)).status).toBe(200);
    expect(await timesheets.exportDay(person, D.main)).toMatchObject({ failed: 2 });
    expect(await timesheets.exportDay(person, D.main)).toMatchObject({ failed: 0 });
    const rows = await audited();
    expect(
      rows.map((r) => [r.action, r.entity_id, r.payload.previousHours, r.payload.confirmed]).sort(),
    ).toEqual([
      ["timesheets.delete_entry", String(reports), 0.25, false],
      ["timesheets.update_entry", String(login), 0.5, false],
    ]);
  });

  it("si la persona ya la había borrado en Redmine, no se registra nada", async () => {
    const w = await world();
    const { person, redmine, timesheets, call, confirm, audited } = w;
    await sentMain(w);
    redmine.entries = [];
    await call("POST", `/v1/me/timesheets/${D.main}/reopen`);
    await editMain(w);
    expect((await confirm(D.main)).status).toBe(200);
    expect(await timesheets.exportDay(person, D.main)).toMatchObject({ kind: "done", failed: 0 });
    expect(await audited()).toEqual([]);
  });
});

describe("clave de Redmine (F033)", () => {
  it("con la clave inválida no se envía nada; al guardar otra, se envían las pendientes", async () => {
    const { person, keyRef, invalidated, timesheets, getDay, confirm, entriesOn } = await world();
    keyRef.key = "clave-revocada";
    expect((await confirm(D.key)).status).toBe(200);
    expect(await timesheets.exportDay(person, D.key)).toEqual({ kind: "unauthorized" });
    expect(invalidated).toEqual([person]);
    expect(entriesOn(D.key)).toHaveLength(0);
    expect(await timesheets.exportDay(person, D.key)).toEqual({
      kind: "skipped",
      reason: "no_key",
    });
    expect((await getDay(D.key)).export).toBe("pending");

    // Guardar otra clave encola los días pendientes de la persona.
    keyRef.key = ANA_KEY;
    const days = await timesheets.pendingExports({ personId: person, includeRejected: true });
    expect(days).toEqual([{ personId: person, day: D.key }]);
    expect(await timesheets.exportDay(person, D.key)).toMatchObject({ kind: "done", sent: 2 });
    expect(entriesOn(D.key)).toHaveLength(2);
  });

  it("lo que Redmine rechaza no lo reintenta el cron, pero sí una clave nueva", async () => {
    const { person, N, T, redmine, timesheets, app, getDay, confirm, entriesOn } = await world();
    redmine.rejectIssues.add(N.reports);
    expect((await confirm(D.rejected)).status).toBe(200);
    expect(await timesheets.exportDay(person, D.rejected)).toMatchObject({
      kind: "done",
      sent: 1,
      rejected: 1,
    });
    const line = lineOf(await getDay(D.rejected), T.reports);
    expect(line.export).toMatchObject({
      status: "failed",
      errorKind: "rejected",
      error: "Issue is invalid; Cannot log time on a closed issue",
    });
    // D167: el día rechazado cuenta en «Horas» (una vez) y la lista lo marca como fallido.
    const pendingNow = await timesheets.pendingDays(person);
    expect(pendingNow.rejected).toEqual([D.rejected]);
    expect(pendingNow.unconfirmed.map((d) => d.day)).not.toContain(D.rejected);
    expect(await timesheets.unconfirmedDays(person)).toBe(pendingNow.unconfirmed.length + 1);
    const listed = await app.request(`/v1/me/timesheets?from=${D.rejected}&to=${D.rejected}`);
    expect(((await listed.json()) as { days: { export: string }[] }).days[0]?.export).toBe(
      "failed",
    );
    expect(await timesheets.pendingExports({ includeRejected: false })).not.toContainEqual({
      personId: person,
      day: D.rejected,
    });
    redmine.rejectIssues.clear();
    expect(
      await timesheets.pendingExports({ personId: person, includeRejected: true }),
    ).toContainEqual({ personId: person, day: D.rejected });
    expect(await timesheets.exportDay(person, D.rejected)).toMatchObject({ kind: "done", sent: 1 });
    expect(entriesOn(D.rejected)).toHaveLength(2);
    expect((await timesheets.pendingDays(person)).rejected).toEqual([]);
  });
});
