// Aceptación de P3.4a y P5.6a con Postgres real: `mv_call_stats`, `mv_session_stats` y `mv_work_units`
// (turnos, subagentes y compactaciones; contexto alto con 2 y 3 llamadas; límite efectivo aprendido
// de VS Code, D184), la ficha (coste, rondas, CI y etapas de su PR, horas, D181), lo normal con 9 y
// 10 issues, issues entregadas (D99, D179) y los nombres solo para managers (D92). P3.4b: el trazo
// de Issues, la ficha con los hitos de su PR y la línea de referencia del comentario de la PR.
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { prCommentLabels } from "../../src/main/pr-comment.ts";
import {
  createPrComments,
  createReadModelRefresh,
  type PullRequestComments,
} from "../../src/modules/reporting/index.ts";
import { createDatabase } from "../../src/shared/db/client.ts";
import { fixedClock, type Id, newId, ok, periodOf } from "../../src/shared/kernel/index.ts";
import { postgresSweepRecorder } from "../../src/shared/sweeps/postgres.ts";
import { buildTestApp, type TestApp } from "../support/app.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";

const CLAUDE = "01938000-0000-7000-8000-000000000002";
const SONNET = "anthropic/claude-sonnet-test";
const GPT = "openai/gpt-test";
const NOW = "2026-12-31T12:00:00Z";
const LAUNCH = new Date("2026-12-14T23:00:00Z"); // 15 de diciembre en Madrid

let testDb: TestDb | undefined;
let pool: pg.Pool;
let app: TestApp;
let refresh: ReturnType<typeof createReadModelRefresh>;

const ana = newId<"Person">();
const bea = newId<"Person">();
const boss = newId<"Person">();
const device = randomUUID();
const repo = randomUUID();
const project = randomUUID();
const ccSingle = randomUUID();
const ccShared = randomUUID();

const sessionIds = new Map<string, string>();
const session = async (key: string, tool = "claude_code", parent: string | null = null) => {
  const id = randomUUID();
  sessionIds.set(key, id);
  await pool.query(
    `INSERT INTO usage.sessions (id, device_id, tool_kind, external_id, parent_external_id, started_at, last_event_at)
     VALUES ($1, $2, $3, $4, $5, now(), now())`,
    [id, device, tool, key, parent],
  );
  return id;
};

interface Call {
  person?: string;
  session: string;
  at: string;
  initiator?: string | null;
  effort?: string | null;
  input?: number;
  cacheRead?: number;
  limit?: number | null;
  cost?: string;
  provider?: string;
  model?: string | null;
  tool?: string;
  workItem?: string | null;
  chargeCode?: string | null;
}

/** Un uso valorado (FX 1, así los euros son los dólares) y, si se da, imputado. */
const call = async (c: Call): Promise<string> => {
  const id = randomUUID();
  const at = new Date(c.at);
  await pool.query(
    `INSERT INTO usage.usage_events (id, event_id, person_id, device_id, session_id, tool_kind,
       provider_raw, model_raw, occurred_at, period, tok_input, tok_output, tok_cache_read,
       tok_cache_write_5m, tok_cache_write_1h, tok_reasoning, speed, parser_rev, estimated,
       ingested_at, initiator, effort, context_limit)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'raw', $8, $9, $10, 1, $11, 0, 0, 0, 'standard', 1, false,
       now(), $12, $13, $14)`,
    [
      id,
      `evt-${id}`,
      c.person ?? ana,
      device,
      sessionIds.get(c.session),
      c.tool ?? "claude_code",
      c.provider ?? "anthropic",
      at,
      periodOf(at),
      c.input ?? 1000,
      c.cacheRead ?? 0,
      c.initiator === undefined ? "agent" : c.initiator,
      c.effort ?? null,
      c.limit ?? null,
    ],
  );
  await pool.query(
    `INSERT INTO valuation.valuations (usage_event_id, subscription_id, model_id, units, unit, cost_usd,
       api_cost_usd, units_method, fx_rate_date, valued_at)
     VALUES ($1, $2, $3, $4, 'usd', $4, $4, 'reported', '2026-12-04', now())`,
    [id, CLAUDE, c.model === undefined ? SONNET : c.model, c.cost ?? "1"],
  );
  if (c.workItem || c.chargeCode) {
    await pool.query(
      `INSERT INTO attribution.attributions (usage_event_id, status, source, charge_code_id, work_item_id,
         work_item_source, resolved_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())`,
      [
        id,
        c.chargeCode ? "resolved" : "unresolved",
        c.chargeCode ? "work_item" : null,
        c.chargeCode ?? null,
        c.workItem ?? null,
        c.workItem ? "branch" : null,
      ],
    );
  }
  return id;
};

let issueNumber = 100;
const issue = async (o: {
  type: string | null;
  labels?: string[];
  state?: string;
  reason?: string | null;
  closedAt?: string | null;
  chargeCode?: string | null;
  title?: string;
}): Promise<string> => {
  const id = randomUUID();
  issueNumber += 1;
  await pool.query(
    `INSERT INTO catalog.work_items (id, repository_id, number, title, state, type, closed_at, state_reason,
       charge_code_id, labels, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())`,
    [
      id,
      repo,
      issueNumber,
      o.title ?? `Issue ${issueNumber}`,
      o.state ?? (o.closedAt ? "closed" : "open"),
      o.type,
      o.closedAt ?? null,
      o.reason === undefined ? (o.closedAt ? "completed" : null) : o.reason,
      o.chargeCode ?? null,
      o.labels ?? [],
    ],
  );
  return id;
};

type Role = "user" | "manager";
/** Persona de la prueba → su `keycloak_sub`, email y nombre (los de `identity.persons`). */
const people = new Map<Id<"Person">, { sub: string; email: string; name: string }>();
/** Token real de la persona con su rol; las peticiones pasan por la autenticación de forge-api. */
const as = (person: Id<"Person">, role: Role = "user") => {
  const p = people.get(person);
  if (!p) throw new Error("persona desconocida");
  return app.tokens.as(p.sub, { manager: role === "manager", email: p.email, name: p.name });
};

interface Person {
  id: string | null;
  name: string | null;
  me: boolean;
}
interface Normal {
  median: number | null;
  sample: number;
}
interface Row {
  id: string;
  type: string | null;
  costEur: string;
  myCostEur: string | null;
  lastUseAt: string;
  persons: Person[];
  normal: { costEur: Normal };
  note: unknown;
}
interface List {
  today: string;
  calendar: { from: string; to: string };
  facets: { types: (string | null)[]; projects: { id: string; name: string }[] };
  items: (Row & { trace: unknown[] })[];
}
interface Sheet {
  delivered: boolean;
  hours: unknown;
  measures: Record<string, { value: number | null; normal: Normal }>;
  sessions: { person: Person }[];
  changeRequests: unknown[];
  models: unknown[];
}
interface HomeBody {
  person: { id: string; name: string | null };
  issues: { items: { id: string; sessions: unknown[]; unit: unknown }[] };
}

/** La respuesta JSON de la API, con la forma que el test espera de ella. */
const get = async <T = unknown>(
  token: Promise<string>,
  path: string,
): Promise<{ status: number; body: T }> => {
  const res = await app.call(await token, "GET", `/v1${path}`);
  return { status: res.status, body: (await res.json()) as T };
};

let feature: string;
let notPlanned: string;
let noPr: string;
let shared1: string;
const chores: string[] = [];
const tasks: string[] = [];

beforeAll(async () => {
  testDb = await startTestDb();
  pool = testDb.pool;
  const db = createDatabase(pool);
  await pool.query(
    `INSERT INTO pricing.fx_rates (date, usd_eur, source) VALUES ('2026-12-04', 1, 'published')`,
  );
  await pool.query(
    `INSERT INTO pricing.models (id, vendor, display_name, api_price_provider, context_window)
     VALUES ($1, 'anthropic', 'Sonnet', 'anthropic', 200000), ($2, 'openai', 'GPT', 'openai', 400000)`,
    [SONNET, GPT],
  );
  await pool.query(
    `INSERT INTO identity.persons (id, keycloak_sub, email, name, created_at)
     VALUES ($1, 'kc-ana', 'ana@hiberus.com', 'Ana', now()), ($2, 'kc-bea', 'bea@hiberus.com', 'Bea', now()),
            ($3, 'kc-boss', 'boss@hiberus.com', 'Jefa', now())`,
    [ana, bea, boss],
  );
  await pool.query(
    `INSERT INTO catalog.repositories (id, canonical) VALUES ($1, 'github.com/hiberus/picking')`,
    [repo],
  );
  const client = randomUUID();
  await pool.query(`INSERT INTO catalog.clients (id, name) VALUES ($1, 'Acme')`, [client]);
  await pool.query(
    `INSERT INTO catalog.projects (id, client_id, name) VALUES ($1, $2, 'Picking')`,
    [project, client],
  );
  await pool.query(
    `INSERT INTO catalog.charge_codes (id, project_id, name, status, estimated_hours, synced_at)
     VALUES ($1, $3, 'Login', 'open', 4, now()), ($2, $3, 'Varios', 'open', 10, now())`,
    [ccSingle, ccShared, project],
  );

  // S1: turnos, subagente y compactación. Dos llamadas al 70 % o más a cada lado de la
  // compactación: no es sesión con contexto alto.
  await session("s1");
  await session("s1-sub", "claude_code", "s1");
  await call({
    session: "s1",
    at: "2026-12-01T10:00:00Z",
    initiator: "user",
    effort: "high",
    input: 50_000,
  });
  await call({ session: "s1", at: "2026-12-01T10:01:00Z", input: 150_000 });
  await call({ session: "s1", at: "2026-12-01T10:02:00Z", input: 160_000 });
  await call({
    session: "s1-sub",
    at: "2026-12-01T10:02:30Z",
    initiator: "subagent",
    input: 190_000,
    cost: "3",
  });
  await call({
    session: "s1",
    at: "2026-12-01T10:03:00Z",
    initiator: "compaction",
    input: 180_000,
  });
  await call({ session: "s1", at: "2026-12-01T10:04:00Z", input: 145_000 });
  await call({ session: "s1", at: "2026-12-01T10:05:00Z", initiator: "user", input: 150_000 });

  // La issue Feature de la ficha: entregada, con una PR mergeada y horas.
  feature = await issue({
    type: "Feature",
    closedAt: "2026-12-20T10:00:00Z",
    chargeCode: ccSingle,
    title: "Login con SSO",
    labels: ["auth", "backend"],
  });
  // S2 (Ana): tres llamadas seguidas al 70 % o más, imputadas a la Feature.
  await session("s2");
  for (const [i, input] of [150_000, 145_000, 170_000].entries()) {
    await call({
      session: "s2",
      at: `2026-12-16T09:0${i}:00Z`,
      initiator: i === 0 ? "user" : "agent",
      input,
      cacheRead: 100,
      cost: "2",
      workItem: feature,
      chargeCode: ccSingle,
    });
  }
  // Un uso de la tarea sin issue: también cuenta en el reparto de los minutos de la línea.
  await call({ session: "s2", at: "2026-12-16T09:05:00Z", cost: "1", chargeCode: ccSingle });
  // Bea también trabajó en la Feature.
  await session("s3");
  await call({
    person: bea,
    session: "s3",
    at: "2026-12-17T09:00:00Z",
    cost: "1",
    workItem: feature,
  });

  // Su PR: rama creada el 16, lista el 18, dos revisiones humanas del mismo commit y una de bot,
  // un check en rojo en una head anterior y merge el 19.
  const cr = randomUUID();
  await pool.query(
    `INSERT INTO catalog.change_requests (id, repository_id, number, title, head_branch, base_branch, head_sha,
       state, created_at, ready_at, merged_at, closed_at, updated_at, additions, deletions, changed_files, commits)
     VALUES ($1, $2, 7, 'SSO', '101-sso', 'main', 'sha2', 'merged', '2026-12-17T10:00:00Z',
       '2026-12-18T10:00:00Z', '2026-12-19T10:00:00Z', '2026-12-19T10:00:00Z', now(), 120, 30, 6, 4)`,
    [cr, repo],
  );
  await pool.query(
    `INSERT INTO catalog.branches (repository_id, name, created_at) VALUES ($1, '101-sso', '2026-12-16T10:00:00Z')`,
    [repo],
  );
  await pool.query(
    `INSERT INTO catalog.change_request_work_items (change_request_id, work_item_id) VALUES ($1, $2)`,
    [cr, feature],
  );
  await pool.query(
    `INSERT INTO catalog.change_request_reviews (change_request_id, external_id, state, by_bot, commit_sha, submitted_at)
     VALUES ($1, 'r1', 'changes_requested', false, 'sha1', '2026-12-18T12:00:00Z'),
            ($1, 'r2', 'commented', false, 'sha1', '2026-12-18T13:00:00Z'),
            ($1, 'r3', 'commented', true, 'sha2', '2026-12-18T14:00:00Z')`,
    [cr],
  );
  await pool.query(
    `INSERT INTO catalog.change_request_checks (change_request_id, head_sha, kind, external_id, name, conclusion, attempt, completed_at)
     VALUES ($1, 'sha1', 'workflow_run', 'w1', 'ci', 'failure', 1, '2026-12-18T11:00:00Z'),
            ($1, 'sha2', 'workflow_run', 'w2', 'ci', 'success', 1, '2026-12-19T09:00:00Z')`,
    [cr],
  );
  // «Horas»: 60 min en la tarea el 16 con 4 usos, 3 de la Feature → 45 min de la Feature.
  await pool.query(
    `INSERT INTO timesheets.timesheet_lines (id, person_id, day, charge_code_id, minutes_suggested, minutes_final,
       uses, source_windows, updated_at)
     VALUES ($1, $2, '2026-12-16', $3, 45, 60, 4, '[]', now())`,
    [randomUUID(), ana, ccSingle],
  );
  await pool.query(
    `INSERT INTO catalog.project_time_entries (external_id, project_id, charge_code_id, person_id, external_user,
       day, hours, synced_at)
     VALUES ('te-1', $1, $2, $3, '7', '2026-12-16', 9.5, now()),
            ('te-2', $1, $4, $3, '7', '2026-12-16', 3, now())`,
    [project, ccSingle, ana, ccShared],
  );
  // Dos issues en la misma tarea: sin horas de Redmine por issue (D181).
  shared1 = await issue({ type: "Bug", chargeCode: ccShared });
  const shared2 = await issue({ type: "Bug", chargeCode: ccShared });
  await session("s4");
  await call({ session: "s4", at: "2026-12-22T09:00:00Z", workItem: shared1 });
  await call({ session: "s4", at: "2026-12-22T09:10:00Z", workItem: shared2 });

  // Lo normal: 10 Chore entregadas (coste 1…10) y 9 Task; una not_planned y otra entregada sin PR.
  await session("s5");
  for (let i = 1; i <= 10; i++) {
    const id = await issue({ type: "Chore", closedAt: `2026-12-2${i % 9}T10:00:00Z` });
    chores.push(id);
    await call({ session: "s5", at: "2026-12-16T12:00:00Z", cost: String(i), workItem: id });
  }
  for (let i = 1; i <= 9; i++) {
    const id = await issue({ type: "Task", closedAt: "2026-12-21T10:00:00Z" });
    tasks.push(id);
    await call({ session: "s5", at: "2026-12-16T12:00:00Z", workItem: id });
  }
  notPlanned = await issue({
    type: "Chore",
    closedAt: "2026-12-21T10:00:00Z",
    reason: "not_planned",
  });
  await call({ session: "s5", at: "2026-12-16T13:00:00Z", cost: "50", workItem: notPlanned });
  noPr = await issue({ type: "Chore", closedAt: "2026-12-21T11:00:00Z" });
  await call({ session: "s5", at: "2026-12-16T13:00:00Z", cost: "4", workItem: noPr });
  // Antes del lanzamiento: no es entregada.
  const old = await issue({ type: "Chore", closedAt: "2026-12-10T10:00:00Z" });
  await call({ session: "s5", at: "2026-12-09T13:00:00Z", cost: "100", workItem: old });

  // PRs del comentario (P3.4b): una que cierra una Chore (10 entregadas: con referencia), una que
  // cierra una Task (9: sin ella) y otra que cierra una de cada tipo (sin ella).
  await pool.query("UPDATE catalog.repositories SET visibility = 'private' WHERE id = $1", [repo]);
  for (const [number, closes] of [
    [31, [chores[8]]],
    [32, [tasks[0]]],
    [33, [chores[0], tasks[1]]],
  ] as const) {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO catalog.change_requests (id, repository_id, number, title, head_branch, base_branch, head_sha,
         state, created_at, updated_at)
       VALUES ($1, $2, $3, 'PR', $4, 'main', 'sha', 'open', '2026-12-20T10:00:00Z', now())`,
      [id, repo, number, `pr-${number}`],
    );
    for (const w of closes) {
      await pool.query(
        `INSERT INTO catalog.change_request_work_items (change_request_id, work_item_id) VALUES ($1, $2)`,
        [id, w],
      );
    }
  }

  // Copilot: VS Code ve el límite de 128.000 el día 10 y de 100.000 el 14; Copilot CLI no lo da.
  await session("vs", "copilot_vscode");
  await session("cli", "copilot_cli");
  const copilot = { provider: "github-copilot", model: GPT };
  await call({
    ...copilot,
    session: "vs",
    tool: "copilot_vscode",
    at: "2026-12-10T10:00:00Z",
    limit: 128_000,
    input: 64_000,
  });
  await call({
    ...copilot,
    session: "vs",
    tool: "copilot_vscode",
    at: "2026-12-14T10:00:00Z",
    limit: 100_000,
    input: 50_000,
  });
  await call({
    ...copilot,
    session: "cli",
    tool: "copilot_cli",
    at: "2026-12-05T10:00:00Z",
    input: 64_000,
  });
  await call({
    ...copilot,
    session: "cli",
    tool: "copilot_cli",
    at: "2026-12-12T10:00:00Z",
    input: 64_000,
  });
  await call({
    ...copilot,
    session: "cli",
    tool: "copilot_cli",
    at: "2026-12-15T10:00:00Z",
    input: 50_000,
  });

  const clock = fixedClock(NOW);
  refresh = createReadModelRefresh({ db, sweeps: postgresSweepRecorder(db, clock) });
  people.set(ana, { sub: "kc-ana", email: "ana@hiberus.com", name: "Ana" });
  people.set(bea, { sub: "kc-bea", email: "bea@hiberus.com", name: "Bea" });
  people.set(boss, { sub: "kc-boss", email: "boss@hiberus.com", name: "Jefa" });
  app = await buildTestApp(testDb, { clock, launch: LAUNCH });
  expect(await refresh()).toEqual({ refreshed: true });
}, 180_000);

afterAll(async () => {
  await stopTestDb(testDb);
});

const sessionStats = async (key: string) =>
  (
    await pool.query(
      `SELECT calls, user_turns, compactions, high_context, peak_context_pct::float AS peak,
              cost_eur::float AS cost, subagent_cost_eur::float AS subagent
       FROM reporting.mv_session_stats WHERE root_session_id = $1`,
      [sessionIds.get(key)],
    )
  ).rows[0];

describe("reporting.refresh", () => {
  // Base propia: leer otros dashboards rehace líneas de «Horas» y cambia la huella compartida.
  it("sin cambios no rehace nada; con un dato nuevo, sí; forzado, siempre", async () => {
    const own = await startTestDb();
    onTestFinished(() => stopTestDb(own));
    const ownDb = createDatabase(own.pool);
    const ownRefresh = createReadModelRefresh({
      db: ownDb,
      sweeps: postgresSweepRecorder(ownDb, fixedClock(NOW)),
    });
    expect(await ownRefresh()).toEqual({ refreshed: true });
    expect(await ownRefresh()).toEqual({ refreshed: false });
    await own.pool.query(
      "INSERT INTO pricing.fx_rates (date, usd_eur, source) VALUES ('2026-12-14', 0.9, 'published')",
    );
    expect(await ownRefresh()).toEqual({ refreshed: true });
    expect(await ownRefresh()).toEqual({ refreshed: false });
    expect(await ownRefresh({ force: true })).toEqual({ refreshed: true });
  });
});

describe("mv_session_stats (11 § 1)", () => {
  it("turnos de la persona, subagentes en su raíz y una compactación", async () => {
    expect(await sessionStats("s1")).toEqual({
      calls: 7,
      user_turns: 2,
      compactions: 1,
      high_context: false,
      peak: 80, // ni el subagente (95 %) ni la compactación cuentan para el pico (D185)
      cost: 9,
      subagent: 3,
    });
    const turns = await pool.query(
      `SELECT turn_seq, max(turn_calls)::int AS calls, max(turn_effort) AS effort
       FROM reporting.mv_call_stats WHERE root_session_id = $1 GROUP BY turn_seq ORDER BY turn_seq`,
      [sessionIds.get("s1")],
    );
    expect(turns.rows).toEqual([
      { turn_seq: "1", calls: 6, effort: "high" },
      { turn_seq: "7", calls: 1, effort: null },
    ]);
  });

  it("tres niveles son una sesión con todo su coste, llegue antes el padre o el hijo (D109)", async () => {
    for (const [prefix, order] of [
      ["down", ["root", "child", "grandchild"]],
      ["up", ["grandchild", "child", "root"]],
    ] as const) {
      const parent = { root: null, child: `${prefix}-root`, grandchild: `${prefix}-child` };
      for (const [i, level] of order.entries()) {
        await session(`${prefix}-${level}`, "opencode", parent[level]);
        await call({
          session: `${prefix}-${level}`,
          tool: "opencode",
          at: `2026-11-03T10:0${i}:00Z`,
          initiator: level === "root" ? "user" : "agent",
          input: level === "root" ? 20_000 : 190_000,
          cost: { root: "1", child: "2", grandchild: "4" }[level],
        });
        // Con la cadena a medias también se rehace: después tiene que quedar bien igual.
        await refresh();
      }
      expect(await sessionStats(`${prefix}-root`)).toEqual({
        calls: 3,
        user_turns: 1,
        compactions: 0,
        high_context: false,
        peak: 10, // los dos niveles de subagentes no cuentan para el pico (D185)
        cost: 7,
        subagent: 6,
      });
      expect(await sessionStats(`${prefix}-child`)).toBeUndefined();
      expect(await sessionStats(`${prefix}-grandchild`)).toBeUndefined();
    }
  });

  it("si falta el padre, o es de otra herramienta, la última conocida es la raíz", async () => {
    await session("elsewhere", "claude_code");
    await session("orphan", "opencode", "elsewhere");
    await session("orphan-child", "opencode", "orphan");
    await call({ session: "orphan", tool: "opencode", at: "2026-11-04T10:00:00Z", cost: "1" });
    await call({
      session: "orphan-child",
      tool: "opencode",
      at: "2026-11-04T10:01:00Z",
      cost: "2",
    });
    await refresh();
    expect(await sessionStats("orphan")).toMatchObject({ calls: 2, cost: 3, subagent: 2 });
    expect(await sessionStats("orphan-child")).toBeUndefined();
  });

  it("un ciclo no cuelga el refresco y no pierde coste: cada sesión es su propia raíz", async () => {
    await session("loop-a", "opencode", "loop-b");
    await session("loop-b", "opencode", "loop-a");
    await session("loop-tail", "opencode", "loop-b");
    await session("loop-self", "opencode", "loop-self");
    const keys = ["loop-a", "loop-b", "loop-tail", "loop-self"];
    for (const key of keys) {
      await call({ session: key, tool: "opencode", at: "2026-11-05T10:00:00Z", cost: "2" });
    }
    expect(await refresh()).toEqual({ refreshed: true });
    for (const key of keys) {
      expect(await sessionStats(key)).toMatchObject({ calls: 1, cost: 2, subagent: 0 });
    }
  });

  it("2 llamadas al 70 % no hacen una sesión con contexto alto; 3 sí", async () => {
    expect((await sessionStats("s1"))?.high_context).toBe(false);
    expect(await sessionStats("s2")).toMatchObject({ calls: 4, high_context: true, peak: 85.05 });
  });

  it("Copilot CLI sin límite toma el último visto en VS Code para el mismo modelo (D184)", async () => {
    const { rows } = await pool.query(
      `SELECT occurred_at, context_limit FROM reporting.mv_call_stats
       WHERE root_session_id = $1 ORDER BY occurred_at`,
      [sessionIds.get("cli")],
    );
    // Antes de verlo, el primero posterior; después, el vigente en su momento (no el último).
    expect(rows.map((r) => r.context_limit)).toEqual([128_000, 128_000, 100_000]);
  });
});

describe("GET /v1/work-items/{id}/unit (ficha)", () => {
  it("suma el coste de sus usos y muestra rondas, CI y etapas de su PR", async () => {
    const { status, body } = await get<Sheet>(as(boss, "manager"), `/work-items/${feature}/unit`);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      title: "Login con SSO",
      type: "Feature",
      delivered: true,
      costEur: "7.000000", // 3 × 2 de Ana + 1 de Bea
      placement: {
        client: { name: "Acme" },
        project: { name: "Picking" },
        chargeCode: { name: "Login" },
      },
      outcome: {
        changeRequests: 1,
        merged: 1,
        reviewRounds: 1,
        ciRed: true,
        size: { additions: 120, deletions: 30, changedFiles: 6, commits: 4 },
      },
      milestones: {
        branchCreatedAt: "2026-12-16T10:00:00.000Z",
        readyAt: "2026-12-18T10:00:00.000Z",
        firstReviewAt: "2026-12-18T12:00:00.000Z",
        mergedAt: "2026-12-19T10:00:00.000Z",
      },
      // 60 min × 3/4; la tarea solo tiene esta issue: horas de Redmine frente a 4 h, más del doble.
      hours: { forgeMinutes: 45, redmineHours: 9.5, estimatedHours: 4, overEstimate: true },
      work: { sessions: 2, highContextSessions: 1, userTurns: 1 },
    });
    expect(body.measures.durationDays?.value).toBe(3);
    expect(body.measures.reviewRounds?.value).toBe(1);
    expect(body.sessions.map((s) => s.person.name)).toEqual(["Ana", "Bea"]);
    expect(body.changeRequests).toEqual([
      expect.objectContaining({
        number: 7,
        state: "merged",
        reviewRounds: 1,
        ciRed: true,
        // Hitos del trazo: las dos revisiones humanas (no la del bot) y el primer CI en rojo.
        reviewedAt: ["2026-12-18T12:00:00.000Z", "2026-12-18T13:00:00.000Z"],
        ciRedAt: "2026-12-18T11:00:00.000Z",
      }),
    ]);
    expect(body).toMatchObject({ today: "2026-12-31", labels: ["auth", "backend"] });
    expect(body.models).toEqual([
      { modelId: SONNET, modelName: "Sonnet", effort: null, costEur: "7.000000", calls: 4 },
    ]);
  });

  it("quien no es manager no ve otros nombres («Otra persona»)", async () => {
    const { body } = await get<Sheet>(as(ana), `/work-items/${feature}/unit`);
    expect(body.sessions.map((s) => s.person)).toEqual([
      { id: ana, name: "Ana", me: true },
      { id: null, name: null, me: false },
    ]);
    expect(JSON.stringify(body)).not.toContain("Bea");
  });

  it("una tarea con varias issues no da horas de Redmine por issue (D181)", async () => {
    const { body } = await get<Sheet>(as(ana), `/work-items/${shared1}/unit`);
    expect(body.hours).toEqual({
      forgeMinutes: null,
      redmineHours: null,
      estimatedHours: null,
      overEstimate: false,
    });
  });

  it("not_planned no es entregada; una entregada sin PR cuenta en el coste pero no en el ciclo", async () => {
    expect((await get<Sheet>(as(ana), `/work-items/${notPlanned}/unit`)).body.delivered).toBe(
      false,
    );
    const { body } = await get<Sheet>(as(ana), `/work-items/${noPr}/unit`);
    expect(body.delivered).toBe(true);
    expect(body.measures.cost?.value).toBe(4);
    expect(body.measures.durationDays?.value).toBeNull();
    expect(body.measures.reviewRounds?.value).toBeNull();
    // Lo normal de las Chore: las 10 de coste 1…10 y esta (4); ni la not_planned ni la anterior.
    expect(body.measures.cost?.normal).toEqual({ median: 5, sample: 11 });
  });

  it("una issue que no existe → 404", async () => {
    expect((await get<Sheet>(as(ana), `/work-items/${randomUUID()}/unit`)).status).toBe(404);
  });
});

describe("GET /v1/dashboards/work-items (Issues)", () => {
  it("con 9 issues del tipo no hay mediana y con 10 sí", async () => {
    const { body } = await get<List>(
      as(boss, "manager"),
      "/dashboards/work-items?scope=team&from=2026-12",
    );
    const byType = (type: string) => body.items.find((i) => i.type === type)?.normal.costEur;
    expect(byType("Task")).toEqual({ median: null, sample: 9 });
    expect(byType("Chore")).toEqual({ median: 5, sample: 11 });
    expect(body.items.some((i) => i.id === notPlanned)).toBe(false);
  });

  it("«Mías» son las issues con usos de quien mira (D180), con su parte del coste", async () => {
    const { body } = await get<List>(as(bea), "/dashboards/work-items?scope=mine&from=2026-12");
    expect(body.items).toEqual([
      expect.objectContaining({ id: feature, costEur: "7.000000", myCostEur: "1.000000" }),
    ]);
  });

  it("el último uso de cada fila; en «Mías», el de quien mira", async () => {
    const path = "/dashboards/work-items?from=2026-12&type=Feature&scope=";
    const mine = await get<List>(as(ana), `${path}mine`);
    expect(mine.body.items[0]).toMatchObject({
      id: feature,
      lastUseAt: "2026-12-16T09:02:00.000Z",
    });
    // El de Bea, un día después.
    const team = await get<List>(as(ana), `${path}team`);
    expect(team.body.items[0]).toMatchObject({
      id: feature,
      lastUseAt: "2026-12-17T09:00:00.000Z",
    });
  });

  it("en «Todo el equipo», quien no es manager ve «Otra persona»", async () => {
    const { body } = await get<List>(
      as(bea),
      "/dashboards/work-items?scope=team&from=2026-12&type=Feature",
    );
    expect(body.items[0]?.persons).toEqual([
      { id: bea, name: "Bea", me: true },
      { id: null, name: null, me: false },
    ]);
    const manager = await get<List>(
      as(boss, "manager"),
      "/dashboards/work-items?scope=team&type=Feature&from=2026-12",
    );
    expect(manager.body.items[0]?.persons.map((p) => p.name).sort()).toEqual(["Ana", "Bea"]);
  });

  it("la fila lleva la nota de la última semana con usos (D186)", async () => {
    const { body } = await get<List>(
      as(ana),
      "/dashboards/work-items?scope=mine&from=2026-12&type=Feature",
    );
    expect(body.items[0]?.note).toEqual({
      rule: "high_context",
      facts: { sessions: 1, durationMs: 300_000, peakPct: 85, weightPct: 100 },
    });
  });

  it("el trazo de cada fila, el calendario común y los filtros del periodo (P3.4b)", async () => {
    const { body } = await get<List>(
      as(ana),
      "/dashboards/work-items?scope=mine&from=2026-12&type=Feature",
    );
    // El 1 de diciembre es martes: el calendario empieza el lunes 30 de noviembre.
    expect(body.today).toBe("2026-12-31");
    expect(body.calendar).toEqual({ from: "2026-11-30", to: "2026-12-31" });
    // En «Mías», solo las sesiones de quien mira: la de Bea no sale.
    expect(body.items[0]?.trace).toEqual([
      { day: "2026-12-16", costEur: "6.000000", highContext: true },
    ]);
    // Los filtros cuentan todo el periodo, no solo el tipo elegido.
    expect(body.facets.types).toEqual(["Bug", "Chore", "Feature", "Task"]);
    expect(body.facets.projects).toEqual([{ id: project, name: "Picking" }]);
    const team = await get<List>(
      as(boss, "manager"),
      "/dashboards/work-items?scope=team&from=2026-12&type=Feature",
    );
    expect(team.body.items[0]?.trace).toEqual([
      { day: "2026-12-16", costEur: "6.000000", highContext: true },
      { day: "2026-12-17", costEur: "1.000000", highContext: false },
    ]);
  });

  it("un periodo al revés → 400", async () => {
    expect(
      (await get<List>(as(ana), "/dashboards/work-items?from=2026-12&to=2026-11")).status,
    ).toBe(400);
  });
});

describe("GET /v1/dashboards/home (Tu trabajo con la unidad de trabajo)", () => {
  it("dice de quién es la semana; un manager abre la de otra persona y nadie más (D92)", async () => {
    const own = await get<HomeBody>(as(ana), "/dashboards/home?week=2026-12-14");
    expect(own.body.person).toEqual({ id: ana, name: "Ana" });
    const other = await get<HomeBody>(
      as(boss, "manager"),
      `/dashboards/home?week=2026-12-14&personId=${ana}`,
    );
    expect(other.status).toBe(200);
    expect(other.body.person).toEqual({ id: ana, name: "Ana" });
    expect(other.body.issues.items.map((i) => i.id)).toEqual(
      own.body.issues.items.map((i) => i.id),
    );
    expect((await get(as(bea), `/dashboards/home?personId=${ana}`)).status).toBe(403);
  });

  it("hitos, lo normal, la nota de la semana y la sesión con contexto alto en rojo", async () => {
    const { body } = await get<HomeBody>(as(ana), "/dashboards/home?week=2026-12-14");
    const item = body.issues.items.find((i) => i.id === feature);
    expect(item?.sessions).toEqual([{ day: "2026-12-16", costEur: "6.000000", highContext: true }]);
    expect(item?.unit).toMatchObject({
      totalCostEur: "7.000000",
      milestones: { mergedAt: "2026-12-19T10:00:00.000Z" },
      normal: { costEur: { median: null, sample: 1 } },
      timesNormal: null,
      expensive: false,
      note: { rule: "high_context" },
    });
  });
});

describe("comentario de la PR: lo normal de su tipo (D37, D91)", () => {
  it("con 10 issues entregadas del tipo lleva la línea de referencia; con 9 o con tipos mezclados, no", async () => {
    const bodies = new Map<number, string>();
    const comments: PullRequestComments = {
      find: async () => ok(null),
      create: async (_repository, number, body) => {
        bodies.set(number, body);
        return ok(`c-${number}`);
      },
      update: async () => ok(false),
    };
    const db = createDatabase(pool);
    const clock = fixedClock(NOW);
    const publish = createPrComments({
      db,
      comments,
      labels: prCommentLabels,
      sweeps: postgresSweepRecorder(db, clock),
      clock,
      launch: LAUNCH,
      webUrl: "https://forge.test/",
    });
    await publish(null);
    // La Chore de 9 € frente a una mediana de 5 €.
    expect(bodies.get(31)).toBe(
      [
        "<!-- forge:pr-cost -->",
        "**Coste de IA de esta PR: 9,00 €**",
        "Claude Code 9,00 €",
        `1,8 veces lo normal de una Chore. [Ver en Forge](https://forge.test/work-items/${chores[8]})`,
      ].join("\n"),
    );
    expect(bodies.get(32)).toContain("**Coste de IA de esta PR: 1,00 €**");
    expect(bodies.get(32)).not.toContain("veces lo normal");
    expect(bodies.get(33)).not.toContain("veces lo normal");
  });
});
