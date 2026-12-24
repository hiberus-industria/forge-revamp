// Aceptación de P4.6c (D214): el corte de F4 entero, con las órdenes reales (`check` y `apply`) sobre
// Postgres real. Borra lo suyo y nada más; ante cualquier duda no borra y la base queda idéntica; y
// después el worker sigue, los usos nuevos se imputan y se valoran, el primer cierre no ajusta y
// reconfirmar el día del corte no duplica horas en Redmine.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { resolve } from "node:path";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { redmineTimeEntrySink } from "../../src/integrations/redmine/client.ts";
import { DELETED_TABLES, KEPT_TABLES } from "../../src/main/cutover/reset.ts";
import { runCutover } from "../../src/main/cutover/run.ts";
import { prCommentLabels } from "../../src/main/pr-comment.ts";
import { createPeriodsModule } from "../../src/modules/periods/index.ts";
import {
  createPrComments,
  createReadModelRefresh,
  type PullRequestComments,
} from "../../src/modules/reporting/index.ts";
import { createValuationModule } from "../../src/modules/valuation/index.ts";
import { postgresAuditRecorder } from "../../src/shared/audit/postgres.ts";
import { type Day, dayOf, type Id, ok, startOfDay } from "../../src/shared/kernel/index.ts";
import { postgresSweepRecorder } from "../../src/shared/sweeps/postgres.ts";
import { buildTestApp, type TestApp } from "../support/app.ts";
import { ANA_KEY, fakeRedmineFetch, fakeRedmineState } from "../support/fake-redmine.ts";
import type { TestTokens } from "../support/jwt.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";
import { testTimesheetsModule } from "../support/timesheets.ts";
import { settledUsageHistory } from "../support/usage.ts";

/** El corte: miércoles 20 de enero de 2027, a las 8:00 en Madrid. */
const CUT = "2027-01-20" as Day;
const CUT_TIME = "2027-01-20T07:00:00Z";
const OLD_LAUNCH = "2026-12-15" as Day;
const REPO = "github.com/hiberus/picking";
const TASK = 104_821;

let testDb: TestDb | undefined;
let pool: pg.Pool;
let now: Date;

const at = (instant: string) => {
  now = new Date(instant);
};
const clock = { now: () => new Date(now) };

beforeEach(async () => {
  testDb = await startTestDb();
  pool = testDb.pool;
  at(CUT_TIME);
});

afterEach(async () => {
  await stopTestDb(testDb);
});

// ── La base, entera ──────────────────────────────────────────────────────────────────────────

/** Todas las tablas de Forge: las de sus esquemas, sin las de Drizzle ni las de pg-boss. */
const allTables = async (): Promise<string[]> =>
  (
    await pool.query<{ name: string }>(
      `SELECT n.nspname || '.' || c.relname AS name
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p') AND n.nspname NOT LIKE 'pg\\_%'
         AND n.nspname NOT IN ('information_schema', 'drizzle', 'pgboss')
       ORDER BY 1`,
    )
  ).rows.map((r) => r.name);

/** El contenido de cada tabla, fila a fila. */
const dump = async (tables?: readonly string[]): Promise<Record<string, string[]>> => {
  const out: Record<string, string[]> = {};
  for (const table of tables ?? (await allTables())) {
    const { rows } = await pool.query<{ row: string }>(
      `SELECT to_jsonb(t)::text AS row FROM ${table} t ORDER BY 1`,
    );
    out[table] = rows.map((r) => r.row);
  }
  return out;
};

// ── Las órdenes ──────────────────────────────────────────────────────────────────────────────

const run = async (
  args: readonly string[],
  { launch = CUT, input = "", url = testDb?.url }: RunOptions = {},
) => {
  let json = "";
  let text = "";
  const code = await runCutover(args, {
    env: { DATABASE_URL: url, FORGE_LAUNCH_DATE: launch },
    clock,
    readInput: async () => input,
    out: (chunk) => {
      json += chunk;
    },
    say: (message) => {
      text += `${message}\n`;
    },
  });
  return { code, json, text };
};
interface RunOptions {
  launch?: string;
  input?: string;
  url?: string | undefined;
}

/** `check` y lo que haría el usuario: guardar el fichero y apuntar el número de usos. */
const check = async (options: RunOptions = {}) => {
  const r = await run(["check"], options);
  if (r.code !== 0) throw new Error(r.text);
  const report = JSON.parse(r.json);
  return { ...r, report, events: report.deleted["usage.usage_events"] as number };
};
type Checked = Awaited<ReturnType<typeof check>>;

const apply = (accepted: Checked, options: RunOptions & { events?: number } = {}) =>
  run(["apply", "--events", String(options.events ?? accepted.events)], {
    input: accepted.json,
    ...options,
  });

/** `apply` se niega por `reason` y no toca nada. */
const refuses = async (
  accepted: Checked,
  reason: string,
  options: Parameters<typeof apply>[1] = {},
) => {
  const before = await dump();
  const r = await apply(accepted, options);
  expect(r.text).toContain("No se ha borrado nada.");
  expect(r.text).toContain(reason);
  expect(r.code).toBe(1);
  expect(await dump()).toEqual(before);
};

// ── Un equipo con historia ───────────────────────────────────────────────────────────────────

const json = async <T>(r: Response): Promise<T> => {
  if (r.status >= 300) throw new Error(`${r.status} ${await r.text()}`);
  return (await r.json()) as T;
};

/**
 * Un mes de uso real por la API: diciembre confirmado y cerrado; en enero, el 18 confirmado y enviado
 * a Redmine, el 19 sin confirmar y el 20, el del corte, ya confirmado y enviado a primera hora.
 */
const team = async () => {
  at("2026-12-16T08:00:00Z");
  const before = await buildTestApp(testDb as TestDb, { clock, launch: startOfDay(OLD_LAUNCH) });
  const { db } = before;
  const tokens: TestTokens = before.tokens;
  const ana = await tokens.as("kc-ana", { email: "ana@hiberus.com", name: "Ana" });
  const boss = await tokens.as("kc-boss", {
    manager: true,
    email: "boss@hiberus.com",
    name: "Jefa",
  });
  await json(await before.call(boss, "GET", "/v1/me"));
  const { id: device } = await json<{ id: string }>(
    await before.call(ana, "POST", "/v1/devices", {
      deviceId: null,
      label: "ana-pc",
      os: "linux",
      arch: "amd64",
      machineHash: "a".repeat(64),
    }),
  );
  const person = (
    await pool.query<{ id: Id<"Person"> }>(
      "SELECT id FROM identity.persons WHERE keycloak_sub = 'kc-ana'",
    )
  ).rows[0]?.id as Id<"Person">;

  const [client, project, task, repo, issue, pr] = Array.from({ length: 6 }, () => randomUUID());
  const seed: [string, unknown[]][] = [
    [
      `INSERT INTO pricing.fx_rates (date, usd_eur, source)
       VALUES ('2026-12-15', 0.9, 'published')`,
      [],
    ],
    ["INSERT INTO catalog.clients (id, name) VALUES ($1, 'Ferroluz')", [client]],
    [
      "INSERT INTO catalog.projects (id, client_id, name) VALUES ($1, $2, 'Picking')",
      [project, client],
    ],
    [
      `INSERT INTO catalog.external_projects (system, external_id, name, identifier, last_seen_at)
       VALUES ('redmine', '412', 'Picking', 'picking', now())`,
      [],
    ],
    [
      `INSERT INTO catalog.project_members (project_id, external_user, person_id, synced_at)
       VALUES ($1, '57', $2, now())`,
      [project, person],
    ],
    [
      `INSERT INTO catalog.charge_codes (id, project_id, name, status, synced_at)
       VALUES ($1, $2, 'Desarrollo', 'open', now())`,
      [task, project],
    ],
    [
      `INSERT INTO catalog.external_refs (id, entity_type, entity_id, system, kind, external_id)
       VALUES ($1, 'charge_code', $2, 'redmine', 'issue', $3)`,
      [randomUUID(), task, String(TASK)],
    ],
    [
      `INSERT INTO catalog.project_time_entries (external_id, project_id, charge_code_id,
         external_user, day, hours, synced_at)
       VALUES ('te-1', $1, $2, '57', '2026-12-16', 8, now())`,
      [project, task],
    ],
    [
      `INSERT INTO catalog.repositories (id, canonical, github_id, visibility)
       VALUES ($1, $2, 910001, 'private')`,
      [repo, REPO],
    ],
    [
      "INSERT INTO catalog.branches (repository_id, name, created_at) VALUES ($1, '56-csv', now())",
      [repo],
    ],
    [
      `INSERT INTO catalog.work_items (id, repository_id, number, title, state, charge_code_id,
         updated_at)
       VALUES ($1, $2, 56, 'Exportar a CSV', 'open', $3, now())`,
      [issue, repo, task],
    ],
    [
      `INSERT INTO catalog.work_item_branches (work_item_id, repository_id, branch)
       VALUES ($1, $2, '56-csv')`,
      [issue, repo],
    ],
    [
      `INSERT INTO catalog.work_item_events (work_item_id, external_id, kind, at)
       VALUES ($1, 'ev-1', 'reopened', now())`,
      [issue],
    ],
    [
      `INSERT INTO catalog.change_requests (id, repository_id, number, title, head_branch,
         base_branch, head_sha, updated_at, state, created_at)
       VALUES ($1, $2, 101, 'Exportar a CSV', '56-csv', 'main', 'abc', now(), 'open',
         '2026-12-16T08:00:00Z')`,
      [pr, repo],
    ],
    [
      `INSERT INTO catalog.change_request_work_items (change_request_id, work_item_id)
       VALUES ($1, $2)`,
      [pr, issue],
    ],
    [
      `INSERT INTO catalog.change_request_reviews (change_request_id, external_id, state, by_bot,
         submitted_at)
       VALUES ($1, 'r-1', 'approved', false, now())`,
      [pr],
    ],
    [
      `INSERT INTO catalog.change_request_checks (change_request_id, head_sha, kind, external_id,
         name, conclusion, attempt, completed_at)
       VALUES ($1, 'abc', 'check_suite', 'c-1', 'ci', 'success', 1, now())`,
      [pr],
    ],
    [
      `INSERT INTO catalog.webhook_deliveries (delivery_id, event, received_at)
       VALUES ('d-1', 'push', now())`,
      [],
    ],
    [
      `INSERT INTO identity.credentials (person_id, system, secret_ciphertext, key_version,
         external_login, last4, updated_at)
       VALUES ($1, 'redmine', '\\x0102ff', '1', 'ana', '4567', now())`,
      [person],
    ],
    [
      `INSERT INTO identity.device_status (device_id, at, cli_version, tools)
       VALUES ($1, now(), '0.6.0', '[]')`,
      [device],
    ],
    [
      `WITH r AS (
         INSERT INTO identity.resync_requests (id, tool_kind, since, min_cli_version, reason,
           requested_by, requested_at)
         VALUES ($1, 'claude_code', '2026-12-16', '0.6.0', 'Prueba', $2, now()) RETURNING id)
       INSERT INTO identity.resync_request_devices (request_id, device_id) SELECT id, $3 FROM r`,
      [randomUUID(), person, device],
    ],
  ];
  for (const [statement, values] of seed) await pool.query(statement, values);

  const redmine = fakeRedmineState();
  redmine.entries = [];
  redmine.issues.set(TASK, {
    id: TASK,
    project: { id: 412 },
    status: { id: 2, is_closed: false },
    subject: "Desarrollo",
  });
  const comments = new Map<string, string>();
  const github: PullRequestComments = {
    find: async () => ok(null),
    create: async (_repository, number, body) => {
      comments.set(`c-${number}`, body);
      return ok(`c-${number}`);
    },
    update: async (_repository, id, body) => {
      comments.set(id, body);
      return ok(true);
    },
  };

  /** Lo que hace forge-worker al arrancar y en cada pasada, con la fecha de lanzamiento dada. */
  const worker = async (launch: Day) => {
    const sweeps = postgresSweepRecorder(db, clock);
    const { timesheets, attribution } = testTimesheetsModule({
      db,
      audit: postgresAuditRecorder(db, clock),
      clock,
      sink: redmineTimeEntrySink({
        baseUrl: "https://redmine.test",
        fetch: fakeRedmineFetch(redmine),
        sleep: async () => {},
      }),
      keys: { keyOf: async () => ANA_KEY, markInvalid: async () => {} },
    });
    const valuation = createValuationModule({
      db,
      usage: settledUsageHistory(db),
      pricing: before.modules.pricing,
      periods: createPeriodsModule({ db }),
      sweeps,
      clock,
    });
    const prices = await before.modules.pricing.snapshot();
    if (!prices.ok) throw new Error(JSON.stringify(prices.error));
    await valuation.sweep();
    await attribution.sweep();
    for (const d of await timesheets.pendingExports({ includeRejected: false })) {
      await timesheets.exportDay(d.personId, d.day);
    }
    await createReadModelRefresh({ db, sweeps })();
    await createPrComments({
      db,
      comments: github,
      labels: prCommentLabels,
      sweeps,
      clock,
      launch: startOfDay(launch),
    })(null);
  };

  let sent = 0;
  /** Un uso de Ana en la rama de la issue, enviado por su CLI ahora mismo. */
  const ingest = async (app: TestApp, occurredAt: string) => {
    sent += 1;
    return json<{ accepted: number; rejected: { reason: string }[] }>(
      await app.call(ana, "POST", "/v1/ingest/events", {
        events: [
          {
            schema: "forge.usage.v1",
            eventId: `sha256:${sent.toString(16).padStart(64, "0")}`,
            occurredAt,
            deviceId: device,
            tool: { kind: "claude_code", version: "2.1.341" },
            parserRev: 1,
            session: { externalId: "s1" },
            provider: { raw: "anthropic" },
            model: { raw: "claude-sonnet-5-5" },
            tokens: {
              input: 1_000_000,
              output: 1000,
              cacheRead: 0,
              cacheWrite5m: 0,
              cacheWrite1h: 0,
              reasoning: 0,
            },
            speed: "standard",
            reported: { costUsd: null, credits: null },
            context: { repo: REPO, branch: "56-csv", path: null, pathKind: null },
            durationMs: 1000,
            estimated: false,
          },
        ],
      }),
    );
  };
  const confirm = async (app: TestApp, day: string) => {
    const { version } = await json<{ version: string }>(
      await app.call(ana, "GET", `/v1/me/timesheets/${day}`),
    );
    await json(await app.call(ana, "POST", `/v1/me/timesheets/${day}/confirm`, { version }));
  };

  // Diciembre, confirmado, enviado y cerrado.
  at("2026-12-16T12:00:00Z");
  await ingest(before, "2026-12-16T09:00:00Z");
  await ingest(before, "2026-12-16T10:00:00Z");
  await worker(OLD_LAUNCH);
  await confirm(before, "2026-12-16");
  await worker(OLD_LAUNCH);
  at("2027-01-08T09:00:00Z");
  await json(await before.call(boss, "POST", "/v1/periods/2026-12/close"));
  // Enero.
  at("2027-01-18T12:00:00Z");
  await ingest(before, "2027-01-18T09:00:00Z");
  await worker(OLD_LAUNCH);
  await confirm(before, "2027-01-18");
  await worker(OLD_LAUNCH);
  at("2027-01-19T12:00:00Z");
  await ingest(before, "2027-01-19T09:00:00Z");
  at("2027-01-20T06:30:00Z");
  await ingest(before, "2027-01-20T06:00:00Z");
  await worker(OLD_LAUNCH);
  await confirm(before, CUT);
  await worker(OLD_LAUNCH);
  // Una asignación a mano, un `forge use` y un uso que se quedó sin valorar.
  await pool.query(
    `INSERT INTO attribution.manual_assignments (usage_event_id, charge_code_id, by_person_id, at)
     SELECT id, $1, $2, now() FROM usage.usage_events ORDER BY occurred_at DESC LIMIT 1`,
    [task, person],
  );
  await pool.query(
    `INSERT INTO attribution.active_contexts (id, person_id, charge_code_id, starts_at)
     VALUES ($1, $2, $3, $4)`,
    [randomUUID(), person, task, now],
  );
  await pool.query(
    `INSERT INTO valuation.pending_valuations (usage_event_id, reason, since, last_tried_at)
     SELECT id, 'no_price', now(), now() FROM usage.usage_events ORDER BY occurred_at DESC LIMIT 1`,
  );
  at(CUT_TIME);
  return { before, tokens, ana, boss, person, task, redmine, comments, worker, ingest, confirm };
};

/** El día del corte sin confirmar: lo normal a primera hora. */
const reopen = async (t: Awaited<ReturnType<typeof team>>, day: string) =>
  json(await t.before.call(t.ana, "POST", `/v1/me/timesheets/${day}/reopen`));

const until = async (condition: () => Promise<boolean>, what: string, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`no llega: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** `apply` ya ha empezado y espera las tablas, que tiene otra sesión. */
const applyWaiting = () =>
  until(
    async () =>
      (
        await pool.query(
          "SELECT 1 FROM pg_locks WHERE NOT granted AND mode = 'AccessExclusiveLock'",
        )
      ).rows.length > 0,
    "apply esperando el bloqueo",
  );

/** Un uso como los que hay, de otro momento. */
const addEvent = (occurredAt: string, period: string) =>
  pool.query(
    `INSERT INTO usage.usage_events
     SELECT (jsonb_populate_record(NULL::usage.usage_events, to_jsonb(e) ||
       jsonb_build_object('id', gen_random_uuid(), 'event_id', gen_random_uuid(),
         'occurred_at', $1::text, 'period', $2::text))).*
     FROM (SELECT * FROM usage.usage_events LIMIT 1) e`,
    [occurredAt, period],
  );

// ── Qué se borra ─────────────────────────────────────────────────────────────────────────────

describe("qué borra el corte (D214)", () => {
  it("cada tabla del esquema está en la lista de borradas o en la de conservadas", async () => {
    const listed = [...Object.keys(DELETED_TABLES), ...Object.keys(KEPT_TABLES)];
    // Si falla por una tabla nueva: decide si el corte la borra y ponla en su lista (reset.ts).
    expect(listed.sort()).toEqual(await allTables());
  });

  it("ninguna tabla conservada depende de una borrada", async () => {
    const { rows } = await pool.query<{ child: string; parent: string }>(
      `SELECT conrelid::regclass::text AS child, confrelid::regclass::text AS parent
       FROM pg_constraint WHERE contype = 'f'`,
    );
    const deleted = new Set(Object.keys(DELETED_TABLES));
    expect(rows.some((r) => deleted.has(r.parent))).toBe(true);
    expect(rows.filter((r) => deleted.has(r.parent) && !deleted.has(r.child))).toEqual([]);
  });

  it("si un día otra tabla depende de las borradas, falla y no borra ninguna", async () => {
    await team();
    await pool.query(
      `CREATE TABLE reporting.future (usage_event_id uuid REFERENCES usage.usage_events(id))`,
    );
    await pool.query("INSERT INTO reporting.future SELECT id FROM usage.usage_events");
    const accepted = await check();
    const before = await dump();
    const r = await apply(accepted);
    expect(r.code).toBe(1);
    expect(r.text).toContain("La orden ha fallado: cannot truncate a table referenced");
    expect(await dump()).toEqual(before);
  });
});

// ── El día del corte ─────────────────────────────────────────────────────────────────────────

describe("el día del corte, entero", () => {
  it("comprueba, se niega si algo cambia, borra solo lo suyo y Forge sigue", async () => {
    const t = await team();
    const redmineOn = (day: string) =>
      t.redmine.entries
        .filter((e) => e.spent_on === day)
        .map((e) => ({ id: e.id, hours: Number(e.hours) }));
    const decemberReport = async (app: TestApp) => {
      const { subscriptions, adjustments, closedAt } = await json<Record<string, unknown>>(
        await app.call(t.boss, "GET", "/v1/periods/2026-12/checklist"),
      );
      return { subscriptions, adjustments, closedAt };
    };
    const december = await decemberReport(t.before);
    expect(redmineOn(CUT)).toHaveLength(1);

    // 1. La comprobación, con la fecha y la imagen de antes todavía: solo lee.
    const untouched = await dump();
    const first = await check({ launch: OLD_LAUNCH });
    expect(await dump()).toEqual(untouched);
    expect(first.report).toMatchObject({
      day: CUT,
      openMonths: [],
      unsent: [],
      unconfirmed: [{ person: "Ana", day: "2027-01-19" }],
      confirmedOnLaunchDay: [{ person: "Ana", day: CUT }],
    });
    for (const [table, rows] of Object.entries(untouched)) {
      expect({ ...first.report.deleted, ...first.report.kept }[table], table).toBe(rows.length);
      // El equipo de prueba tiene de todo: sin filas, no se vería si se borran o se quedan.
      expect(rows.length, table).toBeGreaterThan(0);
    }
    expect(first.text).toContain("Horas confirmadas que Redmine no tiene: no hay.");
    expect(first.text).toContain("- Ana: 19/01/2027");
    expect(first.text).toContain("FORGE_LAUNCH_DATE es 15/12/2026");
    expect(first.text).toContain("apply --events 5");

    // Entre medias, Ana confirma la víspera y llega un uso más.
    at("2027-01-20T07:20:00Z");
    await t.confirm(t.before, "2027-01-19");
    await t.ingest(t.before, "2027-01-20T07:15:00Z");
    await refuses(first, "- Ana, 19/01/2027, #104821 Desarrollo (Picking): 0,25 h, sin enviar");

    // El worker lo envía, se repite la comprobación y, con el worker parado, se borra.
    await t.worker(OLD_LAUNCH);
    at("2027-01-20T07:30:00Z");
    const second = await check();
    expect(second.report.unconfirmed).toEqual([]);
    expect(second.text).not.toContain("Ahora mismo no se podría borrar");
    // Un uso que entra después de comprobar no lo impide: se borra con los demás.
    at("2027-01-20T07:31:00Z");
    await t.ingest(t.before, "2027-01-20T07:30:30Z");
    const kept = Object.keys(KEPT_TABLES);
    const before = await dump(kept);
    const redmineBefore = structuredClone(t.redmine.entries);
    const comment = t.comments.get("c-101");
    expect(comment).toBeDefined();
    const done = await apply(second);
    expect(done.text).toContain("Corte del 20/01/2027 hecho.");
    expect(done.code).toBe(0);
    expect(done.json).toBe("");
    expect(done.text).toMatch(/^Se ha borrado:\n {2}Usos +7$/m);
    expect(done.text).toMatch(/^Se ha conservado:\n {2}Personas +2$/m);
    for (const [table, rows] of Object.entries(await dump(Object.keys(DELETED_TABLES)))) {
      expect(rows, table).toEqual([]);
    }
    const { "shared.audit_log": auditAfter = [], ...restAfter } = await dump(kept);
    const { "shared.audit_log": auditBefore = [], ...restBefore } = before;
    expect(restAfter).toEqual(restBefore);
    // En la auditoría solo se añade la marca: recuentos, sin nombres.
    const added = auditAfter.filter((row) => !auditBefore.includes(row));
    expect(auditAfter).toHaveLength(auditBefore.length + 1);
    expect(added.map((row) => JSON.parse(row))).toEqual([
      expect.objectContaining({
        action: "cutover.reset",
        entity_id: CUT,
        payload: { deleted: { ...second.report.deleted, "usage.usage_events": 7 } },
      }),
    ]);
    expect(added[0]).not.toContain("Ana");

    // Arranca el worker nuevo: no toca Redmine ni el comentario publicado.
    await t.worker(CUT);
    expect(t.redmine.entries).toEqual(redmineBefore);
    expect(t.comments.get("c-101")).toBe(comment);

    // Lo de antes no vuelve a entrar; lo nuevo entra, se imputa y se valora.
    at("2027-01-20T12:00:00Z");
    const after = await buildTestApp(testDb as TestDb, {
      clock,
      launch: startOfDay(CUT),
      tokens: t.tokens,
    });
    expect(await t.ingest(after, "2027-01-19T10:00:00Z")).toMatchObject({
      accepted: 0,
      rejected: [{ reason: "before_launch" }],
    });
    for (const time of ["10:00", "10:20", "11:30"]) {
      expect(await t.ingest(after, `2027-01-20T${time}:00Z`)).toMatchObject({ accepted: 1 });
    }
    await t.worker(CUT);
    const costs = await pool.query<{ code: string; eur: string }>(
      "SELECT charge_code_id AS code, cost_eur::text AS eur FROM reporting.v_event_costs",
    );
    expect(costs.rows).toHaveLength(3);
    for (const row of costs.rows) {
      expect(row.code).toBe(t.task);
      expect(Number(row.eur)).toBeGreaterThan(0);
    }

    // Repetir el borrado no toca los usos nuevos.
    await refuses(second, "El borrado ya se hizo, en el corte del 20/01/2027");

    // Reconfirmar el día del corte corrige la misma entrada de Redmine.
    const [entry] = redmineOn(CUT);
    await t.confirm(after, CUT);
    await t.worker(CUT);
    expect(redmineOn(CUT)).toEqual([{ id: entry?.id, hours: expect.any(Number) }]);
    expect(redmineOn(CUT)[0]?.hours).not.toBe(entry?.hours);
    expect(t.redmine.entries).toHaveLength(redmineBefore.length);

    // El primer cierre: solo enero, sin ajustes; diciembre, como estaba.
    at("2027-02-02T10:00:00Z");
    await json(await after.call(t.boss, "POST", "/v1/periods/2027-01/close"));
    const january = await pool.query<{ adjusts: string | null; events: number }>(
      `SELECT adjusts_period AS adjusts, sum(events)::int AS events
       FROM valuation.period_snapshots WHERE period = '2027-01' GROUP BY 1`,
    );
    expect(january.rows).toEqual([{ adjusts: null, events: 3 }]);
    expect(await decemberReport(after)).toEqual(december);
  });

  it("enseña también las horas que no llegaron a Redmine y los meses sin cerrar", async () => {
    const t = await team();
    await pool.query(
      `UPDATE timesheets.time_entry_exports SET status = 'failed', error_kind = 'rejected'
       WHERE day = '2027-01-18'`,
    );
    // Un día reabierto conserva en Redmine lo que ya se envió: no está por enviar, pero sus horas
    // bajarían igual al confirmarlo otra vez.
    await reopen(t, CUT);
    await pool.query("UPDATE timesheets.time_entry_exports SET status = 'pending' WHERE day = $1", [
      CUT,
    ]);
    await pool.query("UPDATE periods.periods SET status = 'open'");
    const { report, text } = await check();
    expect(report).toMatchObject({
      openMonths: ["2026-12"],
      unsent: [
        {
          person: "Ana",
          day: "2027-01-18",
          task: "Desarrollo",
          project: "Picking",
          taskNumber: String(TASK),
          hours: "0.25",
          status: "failed",
          errorKind: "rejected",
        },
      ],
      unconfirmed: [{ day: "2027-01-19" }],
      confirmedOnLaunchDay: [{ person: "Ana", day: CUT }],
    });
    expect(text).toContain("Meses anteriores sin cerrar:");
    expect(text).toContain("- 12/2026");
    expect(text).toContain("#104821 Desarrollo (Picking): 0,25 h, Redmine lo rechazó");
    expect(text).toContain("Días de hoy ya confirmados o enviados a Redmine:");
    expect(text).toContain("- Ana: 20/01/2027");
    // Cada lista dice qué se pierde.
    for (const meaning of [
      "Se quedan sin cierre ni informe de cliente",
      "No se enviarán nunca: hay que apuntarlas a mano en Redmine",
      "No se podrán confirmar y sus horas no llegarán a Redmine",
      "sus horas en Redmine bajarán a las del uso posterior al corte",
    ]) {
      expect(text).toContain(meaning);
    }
  });

  it("cuenta los meses con uso que nunca se cerraron y los días de Madrid, no los de UTC", async () => {
    await team();
    // Noviembre no tiene fila en `periods`: solo se ve por sus usos.
    await addEvent("2026-11-10T09:00:00Z", "2026-11");
    // Un día sin confirmar de un mes cerrado: ya no se pierde nada.
    await addEvent("2026-12-17T09:00:00Z", "2026-12");
    // Las 23:30 UTC del 16 son las 0:30 del 17 en Madrid.
    await addEvent("2027-01-16T23:30:00Z", "2027-01");
    const { report, text } = await check();
    expect(report.openMonths).toEqual(["2026-11"]);
    expect(report.unconfirmed.map((d: { day: string }) => d.day)).toEqual([
      "2026-11-10",
      "2027-01-17",
      "2027-01-19",
    ]);
    expect(text).toMatch(/^Se borra:\n {2}Usos +8$/m);
    expect(text).toMatch(/^Se conserva:\n {2}Personas +2$/m);
  });

  it("un nombre con caracteres de control no borra ni falsea líneas", async () => {
    await team();
    await pool.query("UPDATE identity.persons SET name = $1 WHERE keycloak_sub = 'kc-ana'", [
      "Ana\u001b[2K\r\u001b[1A\nMeses anteriores sin cerrar: ninguno.",
    ]);
    const { text } = await check();
    expect(text).toContain("- Ana [2K  [1A Meses anteriores sin cerrar: ninguno.: 19/01/2027");
    expect(text.replaceAll("\n", "")).not.toMatch(/\p{Cc}/u);
  });
});

// ── Cuándo no borra ──────────────────────────────────────────────────────────────────────────

describe("no borra si falta algo, y la base queda idéntica", () => {
  it("si hoy no es la fecha de lanzamiento del contenedor", async () => {
    await team();
    const accepted = await check();
    await refuses(accepted, "FORGE_LAUNCH_DATE es 15/12/2026", { launch: OLD_LAUNCH });
    await refuses(accepted, "No hay FORGE_LAUNCH_DATE", { launch: "" });
    // La medianoche es la de Madrid: a las 23:30 UTC ya es otro día.
    at("2027-01-20T23:30:00Z");
    await refuses(accepted, "Hoy es 21/01/2027");
  });

  it("si forge-worker sigue conectado", async () => {
    await team();
    const accepted = await check();
    const worker = new pg.Client({
      connectionString: testDb?.url as string,
      application_name: "forge-worker",
    });
    await worker.connect();
    const reason = "forge-worker, o una versión anterior de Forge, está en marcha (conexiones: 1)";
    expect((await check()).text).toContain(reason);
    await refuses(accepted, reason);
    await worker.end();
  });

  it("si sigue en marcha una versión anterior, que no da su nombre", async () => {
    await team();
    const accepted = await check();
    // Como la abría esa versión: el nombre lo pone pg-boss.
    const boss = new PgBoss({
      connectionString: testDb?.url as string,
      schema: "pgboss",
      supervise: false,
      schedule: false,
    });
    await boss.start();
    try {
      expect((await check()).text).toContain("o una versión anterior de Forge, está en marcha");
      await refuses(accepted, "o una versión anterior de Forge, está en marcha");
    } finally {
      await boss.stop({ graceful: false });
    }
  });

  it("si el esquema no es el de la imagen; la comprobación sí vale con el anterior", async () => {
    await team();
    const accepted = await check();
    const last = await pool.query(
      `DELETE FROM drizzle.__drizzle_migrations
       WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations) RETURNING hash, created_at`,
    );
    const { text } = await check();
    expect(text).toContain("Ahora mismo no se podría borrar:");
    await refuses(accepted, "levanta forge-api con esta misma imagen");
    // Tampoco con una base más nueva que la imagen.
    for (const hash of [last.rows[0].hash, "otra"]) {
      await pool.query(
        "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)",
        [hash, last.rows[0].created_at],
      );
    }
    await refuses(accepted, "levanta forge-api con esta misma imagen");
  });

  it("si la base no es la de la comprobación, o no tiene los usos que contó", async () => {
    await team();
    const accepted = await check();
    const edited = (change: (report: Checked["report"]) => void): Checked => {
      const report = structuredClone(accepted.report);
      change(report);
      return {
        ...accepted,
        json: JSON.stringify(report),
        events: report.deleted["usage.usage_events"],
      };
    };
    await refuses(accepted, "Has escrito 4 usos y la comprobación contó 5.", { events: 4 });
    const elsewhere = edited((r) => {
      r.target = "localhost:5432/forge_restore_test";
    });
    await refuses(elsewhere, "Lo aceptado es de localhost:5432/forge_restore_test");
    const yesterday = edited((r) => {
      r.day = "2027-01-19";
    });
    await refuses(yesterday, "Lo aceptado es del 19/01/2027");
    // Los usos no se borran nunca: si hay menos, es otra base.
    const more = edited((r) => {
      r.deleted["usage.usage_events"] = 6;
    });
    await refuses(more, "no parece la misma base");
    // Y si ya había más de los que contó, también. Un lote que se estaba guardando no cuenta.
    await pool.query(
      `INSERT INTO usage.usage_events
       SELECT (jsonb_populate_record(NULL::usage.usage_events, to_jsonb(e) ||
         jsonb_build_object('id', gen_random_uuid(), 'event_id', gen_random_uuid()))).*
       FROM (SELECT * FROM usage.usage_events LIMIT 1) e, generate_series(1, 501)`,
    );
    await refuses(accepted, "no parece la misma base");
    await pool.query(
      `DELETE FROM usage.usage_events WHERE id = (
         SELECT id FROM usage.usage_events e
         WHERE NOT EXISTS (SELECT 1 FROM attribution.attributions a WHERE a.usage_event_id = e.id)
         LIMIT 1)`,
    );
    expect((await apply(accepted)).code).toBe(0);
  });

  it("si el fichero no es una comprobación entera", async () => {
    await team();
    const accepted = await check();
    const { unsent: _, ...partial } = accepted.report;
    for (const input of ["", accepted.json.slice(0, -20), JSON.stringify(partial)]) {
      await refuses(accepted, "no es la salida completa de check", { input });
    }
  });

  it("si aparece algo sin aceptar en cualquiera de las listas", async () => {
    const t = await team();
    const accepted = await check();
    // Diciembre, reabierto después de comprobar.
    await pool.query("UPDATE periods.periods SET status = 'open'");
    await refuses(accepted, "- 12/2026");
    await pool.query("UPDATE periods.periods SET status = 'closed'");
    // Ana reabre el 18, que no estaba en la lista de días sin confirmar.
    await reopen(t, "2027-01-18");
    await refuses(accepted, "- Ana: 18/01/2027");
    // Con el 18 aceptado, falta el envío del 20, que ahora se queda a medias.
    const again = await check();
    await pool.query(
      "UPDATE timesheets.time_entry_exports SET status = 'pending', hours = 2 WHERE day = $1",
      [CUT],
    );
    await refuses(again, "- Ana, 20/01/2027, #104821 Desarrollo (Picking): 2 h, sin enviar");
    const last = await check();
    // Con otras horas, o de otra tarea del mismo día, es otra pérdida.
    await pool.query("UPDATE timesheets.time_entry_exports SET hours = 3 WHERE day = $1", [CUT]);
    await refuses(last, "- Ana, 20/01/2027, #104821 Desarrollo (Picking): 3 h, sin enviar");
    await pool.query("UPDATE timesheets.time_entry_exports SET hours = 2 WHERE day = $1", [CUT]);
    const other = randomUUID();
    await pool.query(
      `INSERT INTO catalog.charge_codes (id, project_id, name, status, synced_at)
       SELECT $1, project_id, 'Soporte', 'open', now() FROM catalog.charge_codes`,
      [other],
    );
    await pool.query(
      `INSERT INTO timesheets.time_entry_exports (id, person_id, day, charge_code_id, hours, status,
         updated_at)
       VALUES ($1, $2, $3, $4, 2, 'pending', now())`,
      [randomUUID(), t.person, CUT, other],
    );
    await refuses(last, "- Ana, 20/01/2027, Soporte (Picking): 2 h, sin enviar");
    await pool.query("DELETE FROM timesheets.time_entry_exports WHERE charge_code_id = $1", [
      other,
    ]);
    // Las mismas horas en otro estado son la misma pérdida.
    await pool.query(
      `UPDATE timesheets.time_entry_exports SET status = 'failed', error_kind = 'transient'
       WHERE day = $1`,
      [CUT],
    );
    expect((await apply(last)).code).toBe(0);
  });

  it("si alguien confirma el día del corte después de comprobar", async () => {
    const t = await team();
    await reopen(t, CUT);
    // Reabierto, y Redmine ya no tiene su entrada, o no llegó a tenerla: no hay horas que bajar.
    const noEntry = ["status = 'deleted'", "status = 'pending', external_id = NULL"];
    for (const state of noEntry) {
      await pool.query(`UPDATE timesheets.time_entry_exports SET ${state} WHERE day = $1`, [CUT]);
      const { report, text } = await check();
      expect(report.confirmedOnLaunchDay).toEqual([]);
      expect(text).toContain("Días de hoy ya confirmados o enviados a Redmine: no hay.");
    }
    const accepted = await check();
    await t.confirm(t.before, CUT);
    await refuses(accepted, "Días de hoy ya confirmados o enviados a Redmine:");
  });

  it("espera a quien está confirmando, y ve lo que confirma", async () => {
    await team();
    const accepted = await check();
    const other = await pool.connect();
    await other.query("BEGIN");
    await other.query(
      "UPDATE timesheets.time_entry_exports SET status = 'pending', hours = 3 WHERE day = $1",
      ["2027-01-18"],
    );
    const applying = apply(accepted);
    await applyWaiting();
    await other.query("COMMIT");
    other.release();
    const r = await applying;
    expect(r.text).toContain("- Ana, 18/01/2027, #104821 Desarrollo (Picking): 3 h, sin enviar");
    expect(r.code).toBe(1);
    expect((await check()).events).toBe(accepted.events);
  });

  it("si no consigue los bloqueos o alguien está a mitad de una orden", async () => {
    await team();
    const accepted = await check();
    const other = await pool.connect();
    // Una transacción que no termina (una copia de seguridad, por ejemplo).
    await other.query("BEGIN");
    await other.query("SELECT 1 FROM timesheets.timesheet_lines");
    await refuses(accepted, "Alguien está usando esas tablas");
    await other.query("ROLLBACK");
    // Una confirmación que tiene el bloqueo de su día y aún no ha tocado ninguna tabla.
    await other.query("BEGIN");
    await other.query("SELECT pg_advisory_xact_lock(1)");
    await refuses(accepted, "Alguien está usando esas tablas");
    await other.query("ROLLBACK");
    other.release();
    expect((await apply(accepted)).code).toBe(0);
  });

  it("si se corta la conexión con Postgres, y lo explica", async () => {
    await team();
    const accepted = await check();
    const before = await dump();
    const other = await pool.connect();
    await other.query("BEGIN");
    await other.query("SELECT 1 FROM timesheets.timesheet_lines");
    const applying = apply(accepted);
    await applyWaiting();
    await pool.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
       WHERE datname = current_database() AND application_name = 'forge-cutover'`,
    );
    const r = await applying;
    await other.query("ROLLBACK");
    other.release();
    expect(r.code).toBe(1);
    expect(r.text).toContain("La orden ha fallado:");
    expect(r.text).toContain("Para saberlo, repite check.");
    expect(await dump()).toEqual(before);
  });

  it("si se cancela, con el proceso real", async () => {
    await team();
    // El proceso usa el reloj del equipo.
    at(new Date().toISOString());
    const launch = dayOf(now);
    const accepted = await check({ launch });
    const before = await dump();
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      const other = await pool.connect();
      await other.query("BEGIN");
      await other.query("SELECT 1 FROM timesheets.timesheet_lines");
      const child = spawn(
        process.execPath,
        ["src/main/cutover.ts", "apply", "--events", String(accepted.events)],
        {
          cwd: resolve(import.meta.dirname, "../.."),
          env: { ...process.env, DATABASE_URL: testDb?.url, FORGE_LAUNCH_DATE: launch },
        },
      );
      let text = "";
      child.stderr.on("data", (chunk) => {
        text += chunk;
      });
      const closed = once(child, "close");
      child.stdin.end(accepted.json);
      await applyWaiting();
      child.kill(signal);
      expect(await closed).toEqual([130, null]);
      expect(text).toContain("Orden cancelada. Para saber si llegó a borrar, repite check.");
      // Con las tablas ya libres, su sesión acaba sin borrar.
      await other.query("ROLLBACK");
      other.release();
      await until(
        async () =>
          (
            await pool.query(
              `SELECT 1 FROM pg_stat_activity
               WHERE datname = current_database() AND application_name = 'forge-cutover'`,
            )
          ).rows.length === 0,
        "la sesión de apply cerrada",
      );
      expect(await dump()).toEqual(before);
    }
  });

  it("si algo falla después de vaciar las tablas", async () => {
    await team();
    const accepted = await check();
    await pool.query(
      `CREATE FUNCTION pg_temp_fail() RETURNS trigger LANGUAGE plpgsql
       AS $$ BEGIN RAISE EXCEPTION 'sin espacio en disco'; END $$`,
    );
    await pool.query(
      `CREATE TRIGGER fail BEFORE INSERT ON shared.audit_log
       FOR EACH ROW EXECUTE FUNCTION pg_temp_fail()`,
    );
    const before = await dump();
    const r = await apply(accepted);
    expect(r.code).toBe(1);
    expect(r.text).toContain("La orden ha fallado: sin espacio en disco");
    expect(await dump()).toEqual(before);
  });
});

describe("las órdenes", () => {
  it("dice a qué servidor y base se conecta, sin credenciales", async () => {
    const url = new URL(testDb?.url as string);
    url.password = "";
    const { text, json: output } = await check();
    const target = `${url.hostname}:${url.port}/${testDb?.name}`;
    expect(text).toContain(`Base de datos: ${target}`);
    expect(JSON.parse(output).target).toBe(target);
    const secret = new URL(testDb?.url as string);
    expect(text).not.toContain(`${secret.username}:`);
  });

  it("mal escritas no hacen nada; sin conexión o en otra base, lo dicen", async () => {
    for (const args of [
      [],
      ["borrar"],
      ["apply"],
      ["apply", "--events", "cinco"],
      ["check", "--events", "5"],
      ["check", "--force"],
    ]) {
      expect(await run(args)).toMatchObject({ code: 2, text: expect.stringContaining("Uso:") });
    }
    const missing = await run(["check"], { url: "" });
    expect(missing).toMatchObject({ code: 1, text: expect.stringContaining("DATABASE_URL") });
    const secret = "postgres://forge:s3creto@127.0.0.1:1/forge";
    const down = await run(["check"], { url: secret });
    expect(down).toMatchObject({ code: 1, json: "" });
    expect(down.text).toContain("La orden ha fallado");
    expect(down.text).not.toContain("s3creto");
    // Si no es una URL, o la contraseña lleva algo sin escapar, tampoco enseña nada de ella.
    for (const url of [
      "host=db password=s3creto user=forge",
      "https://forge:s3creto@db/forge",
      "postgres://forge:12#s3creto@db:5432/forge",
      "postgres://forge:12/s3creto@db:5432/forge",
      "postgres://forge:12?s3creto@db:5432/forge",
    ]) {
      expect(await run(["check"], { url })).toEqual({
        code: 1,
        json: "",
        text: "Configuración no válida: DATABASE_URL: no es una URL de Postgres válida\n",
      });
    }
    const other = new URL(testDb?.url as string);
    other.pathname = "/postgres";
    const notForge = await run(["check"], { url: other.toString() });
    expect(notForge).toMatchObject({ code: 1, json: "" });
    expect(notForge.text).toContain("No es una base de Forge");
  });
});
