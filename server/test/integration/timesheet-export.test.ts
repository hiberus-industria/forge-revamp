// Aceptación de P2.4a2 con Postgres real y un Redmine falso detrás del `TimeEntrySink`: una entrada
// por tarea-día, confirmar dos veces no duplica, un POST sin respuesta + reintento no duplica
// (reconciliación por la marca `[Forge]`), reabrir y cambiar horas corrige solo las entradas de
// Forge, la clave inválida no envía nada y al guardar otra se envían las pendientes (D70, D160).
import { randomUUID } from "node:crypto";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Hono } from "hono";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { redmineTimeEntrySink } from "../../src/integrations/redmine/client.ts";
import type { AttributionModule } from "../../src/modules/attribution/index.ts";
import type { PersonDayRef, TimesheetsModule } from "../../src/modules/timesheets/index.ts";
import { postgresAuditRecorder } from "../../src/shared/audit/postgres.ts";
import { createDatabase } from "../../src/shared/db/client.ts";
import { type Clock, type Day, type Id, newId, periodOf } from "../../src/shared/kernel/index.ts";
import {
  ANA_KEY,
  type FakeRedmineState,
  fakeRedmineFetch,
  fakeRedmineState,
} from "../support/fake-redmine.ts";
import { testTimesheetsModule } from "../support/timesheets.ts";
import { startPostgres } from "./postgres.ts";

let container: StartedPostgreSqlContainer;
let pool: pg.Pool;
let attribution: AttributionModule;
let timesheets: TimesheetsModule;
let app: Hono;
let redmine: FakeRedmineState;

const clock: Clock = { now: () => new Date("2026-12-14T09:00:00Z") };
const person = randomUUID() as Id<"Person">;
const device = randomUUID();
let session: string;

/** La clave de la persona tal como la ve identity: `null` sin clave o tras un 401. */
let key: string | null = ANA_KEY;
const invalidated: string[] = [];
const requested: PersonDayRef[] = [];

const INTERNAL = "01938000-0000-7000-8000-000000000100";
const PROJECT = randomUUID();
const REPO = randomUUID();
const T = { login: "", reports: "" };
const D = {
  main: "2026-12-10" as Day,
  lost: "2026-12-09" as Day,
  key: "2026-12-08" as Day,
  rejected: "2026-12-07" as Day,
};

const addChargeCode = async (name: string, number: string) => {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO catalog.charge_codes (id, project_id, name, status, synced_at)
     VALUES ($1, $2, $3, 'open', now())`,
    [id, PROJECT, name],
  );
  await pool.query(
    `INSERT INTO catalog.external_refs (id, entity_type, entity_id, system, kind, external_id)
     VALUES ($1, 'charge_code', $2, 'redmine', 'issue', $3)`,
    [randomUUID(), id, number],
  );
  return id;
};

const addWorkItem = async (number: number, chargeCodeId: string, branch: string) => {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO catalog.work_items (id, repository_id, number, title, state, charge_code_id, updated_at)
     VALUES ($1, $2, $3, $4, 'open', $5, now())`,
    [id, REPO, number, `Issue ${number}`, chargeCodeId],
  );
  await pool.query(
    `INSERT INTO catalog.work_item_branches (work_item_id, repository_id, branch) VALUES ($1, $2, $3)`,
    [id, REPO, branch],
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
       1, 1, 0, 0, 0, 0, 'standard', 1, false, now(), 'github.com/hiberus/picking', $8)`,
    [id, `evt-${id}`, person, device, session, when, periodOf(when), branch],
  );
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

// biome-ignore lint/suspicious/noExplicitAny: vista JSON del día
type DayJson = any;
const getDay = async (day: Day): Promise<DayJson> =>
  (await call("GET", `/v1/me/timesheets/${day}`)).body;
const lineOf = (d: DayJson, chargeCodeId: string) =>
  // biome-ignore lint/suspicious/noExplicitAny: vista JSON del día
  d.lines.find((l: any) => l.chargeCode?.id === chargeCodeId);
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

beforeAll(async () => {
  ({ container, pool } = await startPostgres());
  const db = createDatabase(pool);
  redmine = fakeRedmineState();
  // Sin la entrada [Forge] de los fixtures: cada caso crea las suyas.
  redmine.entries = redmine.entries.filter((e) => e.id !== 88001);
  redmine.issues.set(4600, {
    id: 4600,
    project: { id: 412 },
    status: { id: 2, is_closed: false },
    subject: "Informes",
  });
  ({ timesheets, attribution } = testTimesheetsModule({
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
      keyOf: async () => key,
      markInvalid: async (p) => {
        invalidated.push(p);
        key = null;
      },
    },
  }));
  app = new Hono();
  app.use(async (c, next) => {
    c.set("current" as never, { person: { id: person }, roles: ["user"] } as never);
    await next();
  });
  app.route("/v1/me/timesheets", timesheets.routes.timesheets as never);

  session = randomUUID();
  await pool.query(
    `INSERT INTO usage.sessions (id, device_id, tool_kind, external_id, started_at, last_event_at)
     VALUES ($1, $2, 'claude_code', 's1', now(), now())`,
    [session, device],
  );
  await pool.query("INSERT INTO catalog.projects (id, client_id, name) VALUES ($1, $2, 'Forge')", [
    PROJECT,
    INTERNAL,
  ]);
  await pool.query(
    `INSERT INTO catalog.repositories (id, canonical) VALUES ($1, 'github.com/hiberus/picking')`,
    [REPO],
  );
  T.login = await addChargeCode("Login", "4521");
  T.reports = await addChargeCode("Informes", "4600");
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
    issue: { id: 4521 },
    user: { id: 57 },
    hours: 1,
    comments: "Reunión con el cliente",
    spent_on: D.main,
  });
  await attribution.sweep();
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await container?.stop();
});

describe("confirmar y enviar", () => {
  it("dos issues con la misma tarea → una entrada; con tareas distintas → dos", async () => {
    expect((await confirm(D.main)).status).toBe(200);
    expect(requested).toEqual([{ personId: person, day: D.main }]);
    expect((await getDay(D.main)).export).toBe("pending");

    const r = await timesheets.exportDay(person, D.main);
    expect(r).toMatchObject({ kind: "done", sent: 2, failed: 0, rejected: 0 });
    const entries = entriesOn(D.main);
    expect(entries.map((e) => [e.issue, e.hours, e.comments])).toEqual([
      [4521, 1, "Reunión con el cliente"],
      [4521, 0.5, "[Forge] #56 Issue 56; #57 Issue 57"],
      [4600, 0.25, "[Forge] #60 Issue 60"],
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
    // La sincronización de Redmine trae al catálogo las entradas del día, también las de Forge.
    for (const e of entriesOn(D.main)) {
      await pool.query(
        `INSERT INTO catalog.project_time_entries (external_id, project_id, person_id, external_user, day, hours, synced_at)
         VALUES ($1, $2, $3, '57', $4, $5, now())`,
        [String(e.id), PROJECT, person, D.main, e.hours],
      );
    }
    const d = await getDay(D.main);
    expect(d.workday.trackerHours).toBe(1);
  });
});

describe("reconciliación (D70)", () => {
  it("un POST sin respuesta + reintento no duplica: adopta la entrada [Forge]", async () => {
    expect((await confirm(D.lost)).status).toBe(200);
    redmine.lostResponses.set("POST /time_entries.json", 1);
    const first = await timesheets.exportDay(person, D.lost);
    expect(first).toMatchObject({ kind: "done", sent: 1, failed: 1 });
    expect((await getDay(D.lost)).export).toBe("failed");
    expect(entriesOn(D.lost)).toHaveLength(2);

    // El cron recoge los fallidos transitorios.
    const pending = await timesheets.pendingExports({ includeRejected: false });
    expect(pending).toContainEqual({ personId: person, day: D.lost });
    const retry = await timesheets.exportDay(person, D.lost);
    expect(retry).toMatchObject({ kind: "done", sent: 1, failed: 0 });
    expect(entriesOn(D.lost).map((e) => e.issue)).toEqual([4521, 4600]);
    expect((await getDay(D.lost)).export).toBe("sent");
  });
});

describe("reabrir y reconfirmar", () => {
  it("un día reabierto no se envía: lo enviado sigue hasta reconfirmar", async () => {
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
      [70001, 4521, 1],
      [before[1]?.id, 4521, 2],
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
    const forge = entriesOn(D.main).find((e) => e.comments.startsWith("[Forge]"));
    redmine.entries = redmine.entries.filter((e) => e.id !== forge?.id);
    await call("POST", `/v1/me/timesheets/${D.main}/reopen`);
    expect((await confirm(D.main)).status).toBe(200);
    expect(await timesheets.exportDay(person, D.main)).toMatchObject({ kind: "done", sent: 1 });
    const now = entriesOn(D.main);
    expect(now.map((e) => [e.issue, e.hours])).toEqual([
      [4521, 1],
      [4521, 2],
    ]);
    expect(now[1]?.id).not.toBe(forge?.id);
  });
});

describe("clave de Redmine (F033)", () => {
  it("con la clave inválida no se envía nada; al guardar otra, se envían las pendientes", async () => {
    key = "clave-revocada";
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
    key = ANA_KEY;
    const days = await timesheets.pendingExports({ personId: person, includeRejected: true });
    expect(days).toEqual([{ personId: person, day: D.key }]);
    expect(await timesheets.exportDay(person, D.key)).toMatchObject({ kind: "done", sent: 2 });
    expect(entriesOn(D.key)).toHaveLength(2);
  });

  it("lo que Redmine rechaza no lo reintenta el cron, pero sí una clave nueva", async () => {
    redmine.rejectIssues.add(4600);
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
