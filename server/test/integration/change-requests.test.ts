// Aceptación de P3.1 con Postgres real y un GitHub falso (puertos `CodeHost` y
// `PullRequestComments`): coste de cada PR por la ventana de su rama y sus issues de cierre (D75,
// D122), ramas de integración que entran y salen, el comentario con marcador (un solo comentario
// editado, sin nombres, D59; nada en repos públicos, D177) y las señales de resultado (D90).
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prCommentLabels } from "../../src/main/pr-comment.ts";
import {
  type AttributionModule,
  createAttributionModule,
  type RecomputeScope,
} from "../../src/modules/attribution/index.ts";
import {
  type CatalogModule,
  type ChangeRequestId,
  type CodeHost,
  ciSignals,
  createCatalogLookups,
  reviewRounds,
  type UpstreamChangeRequest,
  type UpstreamCheck,
  type UpstreamIssue,
  type UpstreamRepository,
} from "../../src/modules/catalog/index.ts";
import { createPeriodsModule } from "../../src/modules/periods/index.ts";
import {
  createPrComments,
  type PrCommentResult,
  type PullRequestComments,
} from "../../src/modules/reporting/index.ts";
import { postgresAuditRecorder } from "../../src/shared/audit/postgres.ts";
import { createDatabase } from "../../src/shared/db/client.ts";
import { type Clock, err, type Id, newId, ok, periodOf } from "../../src/shared/kernel/index.ts";
import { postgresSweepRecorder } from "../../src/shared/sweeps/postgres.ts";
import { testCatalogModule } from "../support/catalog.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";
import { settledUsageHistory } from "../support/usage.ts";

let testDb: TestDb | undefined;
let pool: pg.Pool;
let catalog: CatalogModule;
let attribution: AttributionModule;
let publish: (ids: readonly Id<"ChangeRequest">[] | null) => Promise<PrCommentResult>;

const now = new Date("2026-12-15T09:00:00Z");
const clock: Clock = { now: () => new Date(now) };
const person = randomUUID() as Id<"Person">;
const device = randomUUID();
const sessions: Record<string, string> = {};

const INTERNAL = "01938000-0000-7000-8000-000000000100";
const PROJECT = randomUUID();
const INSTALLED = new Date("2026-12-01T00:00:00Z");
/** Reinstalar la App la adelanta. */
let installedAt = INSTALLED;

// ── GitHub falso ─────────────────────────────────────────────────────────────────────────────

const PICKING: UpstreamRepository = {
  externalId: 910001,
  canonical: "github.com/acme/picking",
  defaultBranch: "main",
  visibility: "private",
};
const PUBLIC: UpstreamRepository = {
  externalId: 910002,
  canonical: "github.com/acme/abierto",
  defaultBranch: "main",
  visibility: "public",
};

const gh = {
  issues: new Map<string, UpstreamIssue>(),
  prs: new Map<string, UpstreamChangeRequest>(),
  checks: new Map<string, UpstreamCheck[]>(),
  /** Issues (`canonical#número`) cuya lectura falla. */
  failing: new Set<string>(),
};

const issue = (number: number, extra: Partial<UpstreamIssue> = {}): UpstreamIssue => ({
  repository: PICKING,
  number,
  title: `Issue ${number}`,
  state: "open",
  stateReason: null,
  closedAt: null,
  updatedAt: new Date(now),
  type: null,
  labels: [],
  linkedBranches: [],
  chargeCodeRefs: [],
  reopened: [],
  ...extra,
});

let prUpdated = now.getTime();
const pr = (
  number: number,
  head: string,
  base: string,
  extra: Partial<UpstreamChangeRequest> = {},
): UpstreamChangeRequest => {
  prUpdated += 1000;
  const value: UpstreamChangeRequest = {
    repository: PICKING,
    number,
    title: `PR ${number}`,
    state: "open",
    createdAt: new Date("2026-12-10T06:00:00Z"),
    readyAt: new Date("2026-12-10T06:00:00Z"),
    mergedAt: null,
    closedAt: null,
    updatedAt: new Date(prUpdated),
    headBranch: head,
    baseBranch: base,
    headSha: `sha-${number}-1`,
    additions: 10,
    deletions: 2,
    changedFiles: 3,
    commits: 1,
    closingIssues: [],
    reviews: [],
    ...extra,
  };
  gh.prs.set(`${value.repository.canonical}#${number}`, value);
  return value;
};

const fakeHost: CodeHost = {
  repositories: async () => ok([PICKING, PUBLIC]),
  repository: async (id) => ok([PICKING, PUBLIC].find((r) => r.externalId === id) ?? null),
  issues: async (canonical, filter) => {
    const all = [...gh.issues.values()].filter((i) => i.repository.canonical === canonical);
    return ok("state" in filter ? all.filter((i) => i.state === "open") : all);
  },
  issue: async (canonical, number) => {
    if (gh.failing.has(`${canonical}#${number}`)) {
      return err({ kind: "unavailable", reason: "HTTP 502" });
    }
    const found = gh.issues.get(`${canonical}#${number}`);
    return ok(found ? { kind: "found", issue: found } : { kind: "gone" });
  },
  issueByNodeId: async () => ok(null),
  installedAt: async () => ok(installedAt),
  changeRequests: async (canonical, since) =>
    ok(
      [...gh.prs.values()]
        .filter((p) => p.repository.canonical === canonical && p.updatedAt >= since)
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()),
    ),
  changeRequest: async (canonical, number) => ok(gh.prs.get(`${canonical}#${number}`) ?? null),
  checks: async (_canonical, sha) => ok(gh.checks.get(sha) ?? []),
};

const posted = new Map<string, { repository: string; number: number; body: string }>();
const calls = { create: 0, update: 0, find: 0 };
const fakeComments: PullRequestComments = {
  async find(repository, number, marker) {
    calls.find += 1;
    const hit = [...posted].find(
      ([, c]) => c.repository === repository && c.number === number && c.body.includes(marker),
    );
    return ok(hit ? hit[0] : null);
  },
  async create(repository, number, body) {
    calls.create += 1;
    const id = String(1000 + posted.size);
    posted.set(id, { repository, number, body });
    return ok(id);
  },
  async update(_repository, id, body) {
    calls.update += 1;
    const c = posted.get(id);
    if (!c) return ok(false);
    posted.set(id, { ...c, body });
    return ok(true);
  },
};
const commentsOn = (number: number, repository = PICKING.canonical) =>
  [...posted.values()].filter((c) => c.repository === repository && c.number === number);

// ── Datos ────────────────────────────────────────────────────────────────────────────────────

const addEvent = async (e: {
  at: string;
  branch: string;
  usd: number;
  tool?: "claude_code" | "opencode" | "codex";
}) => {
  const id = newId<"UsageEvent">();
  const at = new Date(e.at);
  const tool = e.tool ?? "claude_code";
  await pool.query(
    `INSERT INTO usage.usage_events (id, event_id, person_id, device_id, session_id, tool_kind,
       provider_raw, model_raw, occurred_at, period, tok_input, tok_output, tok_cache_read,
       tok_cache_write_5m, tok_cache_write_1h, tok_reasoning, speed, parser_rev, estimated,
       ingested_at, ctx_repo, ctx_branch)
     VALUES ($1, $2, $3, $4, $5, $6, 'anthropic', 'claude-sonnet-5-5', $7, $8,
       1, 1, 0, 0, 0, 0, 'standard', 1, false, now(), 'github.com/acme/picking', $9)`,
    [id, `evt-${id}`, person, device, sessions[tool], tool, at, periodOf(at), e.branch],
  );
  const subscription = (
    await pool.query("SELECT id FROM pricing.subscriptions ORDER BY id LIMIT 1")
  ).rows[0] as { id: string };
  await pool.query(
    `INSERT INTO valuation.valuations (usage_event_id, subscription_id, units, unit, cost_usd,
       units_method, fx_rate_date, valued_at)
     VALUES ($1, $2, 1, 'usd', $3, 'calculated', '2026-12-10', now())`,
    [id, subscription.id, e.usd],
  );
  return id;
};

const sync = async () => {
  const r = await catalog.code.sync?.();
  if (!r?.ok) throw new Error(`sync: ${JSON.stringify(r)}`);
  await attribution.sweep();
  return r.value;
};

const handle = async (signal: Parameters<NonNullable<CatalogModule["code"]["handle"]>>[0]) => {
  const r = await catalog.code.handle?.(signal);
  if (!r?.ok) throw new Error(`signal: ${JSON.stringify(r)}`);
};

const prRow = async (number: number, repository = PICKING) =>
  (
    await pool.query(
      `SELECT c.* FROM catalog.change_requests c JOIN catalog.repositories r ON r.id = c.repository_id
       WHERE r.github_id = $1 AND c.number = $2`,
      [repository.externalId, number],
    )
  ).rows[0] as
    | {
        id: ChangeRequestId;
        state: string;
        head_integration: boolean;
        base_branch: string;
        ready_at: Date | null;
        closed_at: Date | null;
      }
    | undefined;

/** Coste en euros de la PR (suma de la vista), con dos decimales. */
const costOf = async (number: number): Promise<string> => {
  const row = await prRow(number);
  if (!row) throw new Error(`PR ${number} no está`);
  const { rows } = await pool.query(
    `SELECT coalesce(sum(cost_eur), 0)::numeric(12,2)::text AS total
     FROM reporting.v_change_request_costs WHERE change_request_id = $1`,
    [row.id],
  );
  return (rows[0] as { total: string }).total;
};

const merged: ChangeRequestId[] = [];

// Cada test parte de una base y un GitHub falso propios: el catálogo de código y los comentarios
// son de todo el repo, y cada test crea lo que necesita (`withPr100`, …).
beforeEach(async () => {
  installedAt = INSTALLED;
  gh.issues.clear();
  gh.prs.clear();
  gh.checks.clear();
  gh.failing.clear();
  posted.clear();
  Object.assign(calls, { create: 0, update: 0, find: 0 });
  merged.length = 0;
  testDb = await startTestDb();
  pool = testDb.pool;
  const db = createDatabase(pool);
  const audit = postgresAuditRecorder(db, clock);
  attribution = createAttributionModule({
    db,
    usage: settledUsageHistory(db),
    catalog: createCatalogLookups(db),
    periods: createPeriodsModule({ db }),
    audit,
    sweeps: postgresSweepRecorder(db, clock),
    clock,
  });
  catalog = testCatalogModule({
    db,
    audit,
    clock,
    codeHost: fakeHost,
    workItemsChanged: async (change) => {
      await attribution.recompute(change as unknown as RecomputeScope);
    },
    changeRequestMerged: async (id) => {
      merged.push(id);
    },
  });
  publish = createPrComments({
    db,
    comments: fakeComments,
    labels: prCommentLabels,
    sweeps: postgresSweepRecorder(db, clock),
    clock,
  });
  for (const tool of ["claude_code", "opencode", "codex"]) {
    sessions[tool] = randomUUID();
    await pool.query(
      `INSERT INTO usage.sessions (id, device_id, tool_kind, external_id, started_at, last_event_at)
       VALUES ($1, $2, $3, $4, now(), now())`,
      [sessions[tool], device, tool, `s-${tool}`],
    );
  }
  await pool.query(
    `INSERT INTO pricing.fx_rates (date, usd_eur, source) VALUES ('2026-12-10', 1, 'published')
     ON CONFLICT DO NOTHING`,
  );
  await pool.query(
    "INSERT INTO catalog.projects (id, client_id, name) VALUES ($1, $2, 'Picking')",
    [PROJECT, INTERNAL],
  );
  const chargeCode = randomUUID();
  await pool.query(
    `INSERT INTO catalog.charge_codes (id, project_id, name, status, synced_at)
     VALUES ($1, $2, 'Migrar autenticación a OIDC', 'open', now())`,
    [chargeCode, PROJECT],
  );
  await pool.query(
    `INSERT INTO catalog.external_refs (id, entity_type, entity_id, system, kind, external_id)
     VALUES ($1, 'charge_code', $2, 'redmine', 'issue', '4821')`,
    [randomUUID(), chargeCode],
  );
  // La tarea ya está en el catálogo: el campo «Redmine» casa sin preguntar al gestor.
  gh.issues.set(
    `${PICKING.canonical}#56`,
    issue(56, { linkedBranches: ["56-login"], chargeCodeRefs: ["4821"] }),
  );
  await catalog.code.handle?.({
    kind: "branch_created",
    repository: PICKING,
    branch: "56-login",
    at: "2026-12-10T08:00:00.000Z",
  });
  await catalog.code.handle?.({
    kind: "branch_created",
    repository: PICKING,
    branch: "spike-cache",
    at: "2026-12-10T12:00:00.000Z",
  });
}, 120_000);

afterEach(async () => {
  await stopTestDb(testDb);
});

/** La PR 100 de `56-login`, que cierra la issue 56: 12 $ de Claude Code y 3,50 $ de opencode. */
const withPr100 = async () => {
  await addEvent({ at: "2026-12-10T09:00:00Z", branch: "56-login", usd: 12 });
  await addEvent({ at: "2026-12-10T10:00:00Z", branch: "56-login", usd: 3.5, tool: "opencode" });
  pr(100, "56-login", "main", {
    closingIssues: [{ repository: PICKING, number: 56 }],
  });
  await sync();
};

/** La PR 100 ya con su comentario de coste publicado. */
const withPr100Commented = async () => {
  await withPr100();
  await publish(null);
  expect(commentsOn(100)).toHaveLength(1);
};

describe("coste de una PR", () => {
  it("suma su rama desde que se creó y sus issues de cierre, por herramienta y tarea", async () => {
    await withPr100();
    expect(await costOf(100)).toBe("15.50");
    const row = await prRow(100);
    expect(row).toMatchObject({ state: "open", head_integration: false, base_branch: "main" });
  });

  it("un uso en develop no entra en ninguna PR, ni en la que sale de develop", async () => {
    await withPr100();
    await addEvent({ at: "2026-12-10T09:30:00Z", branch: "develop", usd: 5 });
    pr(101, "develop", "main");
    await sync();
    expect((await prRow(101))?.head_integration).toBe(true);
    expect(await costOf(101)).toBe("0.00");
    expect(await costOf(100)).toBe("15.50");
  });

  it("tras una PR develop → pre, un uso en pre no entra en la PR pre → main", async () => {
    await addEvent({ at: "2026-12-11T09:00:00Z", branch: "pre", usd: 7 });
    pr(103, "pre", "main");
    await sync();
    // `pre` aún no es destino de nada: la PR pre → main suma su rama (pre no tiene fila de
    // creación: la ventana empieza en su primer uso, D122).
    expect(await costOf(103)).toBe("7.00");
    pr(102, "develop", "pre");
    await sync();
    expect((await prRow(103))?.head_integration).toBe(true);
    expect(await costOf(103)).toBe("0.00");
  });

  it("con la PR 56-login-parte2 → 56-login, la PR de 56-login sigue sumando su rama", async () => {
    await withPr100();
    pr(104, "56-login-parte2", "56-login");
    await sync();
    expect((await prRow(100))?.head_integration).toBe(false);
    expect(await costOf(100)).toBe("15.50");
  });

  it("un uso antes de crearse la rama no cuenta; si la rama pasa a ser destino, la PR se recalcula", async () => {
    await addEvent({ at: "2026-12-10T11:00:00Z", branch: "spike-cache", usd: 4 });
    await addEvent({ at: "2026-12-10T13:00:00Z", branch: "spike-cache", usd: 6 });
    pr(105, "spike-cache", "main");
    await sync();
    expect(await costOf(105)).toBe("6.00");
    await publish(null);
    expect(commentsOn(105)[0]?.body).toContain("6,00 €");

    pr(106, "spike-cache-2", "spike-cache");
    await sync();
    expect((await prRow(105))?.head_integration).toBe(true);
    expect(await costOf(105)).toBe("0.00");
    await publish(null);
    expect(commentsOn(105)).toHaveLength(1);
    expect(commentsOn(105)[0]?.body).toContain("**Coste de IA de esta PR: 0,00 €**");
  });

  it("una PR creada antes de instalar la App no se importa (D75)", async () => {
    pr(90, "viejo", "main", { createdAt: new Date("2026-11-20T10:00:00Z") });
    await sync();
    expect(await prRow(90)).toBeUndefined();
  });

  it("con la App reinstalada, una PR que ya estaba sigue hasta el merge; las otras de antes no entran", async () => {
    await withPr100();
    installedAt = new Date("2026-12-14T00:00:00Z");
    const mergedAt = new Date("2026-12-15T08:30:00Z");
    pr(100, "56-login", "main", {
      state: "merged",
      mergedAt,
      closedAt: mergedAt,
      closingIssues: [{ repository: PICKING, number: 56 }],
    });
    pr(107, "otra", "main");
    await sync();
    expect(await prRow(100)).toMatchObject({ state: "merged", closed_at: mergedAt });
    expect(merged).toEqual([(await prRow(100))?.id]);
    expect(await costOf(100)).toBe("15.50");
    expect(await prRow(107)).toBeUndefined();
  });

  it("las issues de cierre de una PR no traen la rama por defecto del repo: se queda la que era", async () => {
    await withPr100();
    pr(100, "56-login", "main", {
      closingIssues: [{ repository: { ...PICKING, defaultBranch: null }, number: 56 }],
    });
    await handle({ kind: "change_request", repository: PICKING, number: 100 });
    const repo = await pool.query(
      "SELECT default_branch FROM catalog.repositories WHERE github_id = $1",
      [PICKING.externalId],
    );
    expect(repo.rows).toEqual([{ default_branch: "main" }]);
  });
});

describe("comentario de coste", () => {
  it("total, desglose por herramienta y tarea, sin nombres de personas (D37, D59)", async () => {
    await withPr100();
    // Una PR que sale de develop, sin coste.
    await addEvent({ at: "2026-12-10T09:30:00Z", branch: "develop", usd: 5 });
    pr(101, "develop", "main");
    await sync();
    expect(await prRow(101)).toBeDefined();
    await publish(null);
    const [comment] = commentsOn(100);
    expect(comment?.body).toBe(
      [
        "<!-- forge:pr-cost -->",
        "**Coste de IA de esta PR: 15,50 €**",
        "Claude Code 12,00 €, opencode 3,50 €",
        "Redmine #4821 Migrar autenticación a OIDC",
      ].join("\n"),
    );
    expect(comment?.body).not.toContain(person);
    // Sin coste y sin comentario previo, no se comenta.
    expect(commentsOn(101)).toHaveLength(0);
  });

  it("Codex sale con su nombre si cuesta (VS Code) y no hace comentar si va a 0 € (terminal, D213)", async () => {
    await addEvent({ at: "2026-12-10T09:00:00Z", branch: "56-login", usd: 0, tool: "codex" });
    pr(100, "56-login", "main", { closingIssues: [{ repository: PICKING, number: 56 }] });
    await sync();
    await publish(null);
    expect(commentsOn(100)).toHaveLength(0);
    await addEvent({ at: "2026-12-10T10:00:00Z", branch: "56-login", usd: 1.23, tool: "codex" });
    await sync();
    await publish(null);
    expect(commentsOn(100)[0]?.body).toContain("\nCodex 1,23 €\n");
  });

  it("dos actualizaciones de la PR generan un solo comentario, editado", async () => {
    await withPr100Commented();
    const before = { ...calls };
    await addEvent({ at: "2026-12-10T15:00:00Z", branch: "56-login", usd: 1 });
    await attribution.sweep();
    pr(100, "56-login", "main", {
      title: "PR 100 (editada)",
      closingIssues: [{ repository: PICKING, number: 56 }],
    });
    await sync();
    await publish(null);
    await publish(null);
    expect(commentsOn(100)).toHaveLength(1);
    expect(commentsOn(100)[0]?.body).toContain("16,50 €");
    expect(calls.create - before.create).toBe(0);
    expect(calls.update - before.update).toBe(1);
  });

  it("si se pierde el id del comentario, lo encuentra por el marcador y lo edita", async () => {
    await withPr100Commented();
    const row = await prRow(100);
    await pool.query("DELETE FROM reporting.pr_comments WHERE change_request_id = $1", [row?.id]);
    await addEvent({ at: "2026-12-10T16:00:00Z", branch: "56-login", usd: 1 });
    const r = await publish(null);
    expect(r.failed).toBe(0);
    expect(commentsOn(100)).toHaveLength(1);
    expect(commentsOn(100)[0]?.body).toContain("16,50 €");
  });

  it("en un repo público no comenta (D177)", async () => {
    pr(7, "3-docs", "main", { repository: PUBLIC });
    await sync();
    expect(await prRow(7, PUBLIC)).toBeDefined();
    const r = await publish(null);
    expect(r.skipped).toBeGreaterThan(0);
    expect(commentsOn(7, PUBLIC.canonical)).toHaveLength(0);
  });

  it("al mergearse una PR pide el comentario final, y la reabierta vuelve a abrirse (D175)", async () => {
    const mergedAt = new Date("2026-12-12T10:00:00Z");
    pr(105, "spike-cache", "main", { state: "closed", closedAt: mergedAt });
    await sync();
    expect(await prRow(105)).toMatchObject({ state: "closed" });
    pr(105, "spike-cache", "main");
    await sync();
    expect(await prRow(105)).toMatchObject({ state: "open", closed_at: null });

    pr(100, "56-login", "main", {
      state: "merged",
      mergedAt,
      closedAt: mergedAt,
      closingIssues: [{ repository: PICKING, number: 56 }],
    });
    await handle({ kind: "change_request", repository: PICKING, number: 100 });
    const row = await prRow(100);
    expect(row?.state).toBe("merged");
    expect(merged).toEqual([row?.id]);
    const r = await publish([row?.id as ChangeRequestId]);
    expect(r.failed).toBe(0);
  });
});

describe("lectura cortada (D119, D151)", () => {
  /** Una PR que cierra una issue que no se puede leer: ahí se corta. */
  const failingPr = (number: number, closing: readonly number[] = []) => {
    gh.failing.add(`${PICKING.canonical}#99`);
    pr(number, `${number}-x`, "main", {
      closingIssues: [...closing, 99].map((n) => ({ repository: PICKING, number: n })),
    });
  };

  it("la pasada pide el comentario final de la PR mergeada y revisa las ramas de integración", async () => {
    await addEvent({ at: "2026-12-11T09:00:00Z", branch: "pre", usd: 7 });
    pr(103, "pre", "main");
    await sync();
    expect((await prRow(103))?.head_integration).toBe(false);
    // De la más reciente a la más antigua: la 102 se guarda y la 109 corta.
    const mergedAt = new Date("2026-12-15T08:30:00Z");
    failingPr(109);
    pr(102, "develop", "pre", { state: "merged", mergedAt, closedAt: mergedAt });
    expect((await catalog.code.sync?.())?.ok).toBe(false);
    expect(await prRow(109)).toBeUndefined();
    expect(merged).toEqual([(await prRow(102))?.id]);
    expect((await prRow(103))?.head_integration).toBe(true);
  });

  it("el aviso de una PR recalcula la issue de cierre que sí se leyó", async () => {
    const id = await addEvent({ at: "2026-12-11T09:00:00Z", branch: "57-export", usd: 1 });
    await sync();
    gh.issues.set(`${PICKING.canonical}#57`, issue(57, { chargeCodeRefs: ["4821"] }));
    failingPr(109, [57]);
    const read = await catalog.code.handle?.({
      kind: "change_request",
      repository: PICKING,
      number: 109,
    });
    expect(read).toMatchObject({ ok: false, error: { kind: "unavailable" } });
    const { rows } = await pool.query(
      `SELECT a.status, w.number FROM attribution.attributions a
       LEFT JOIN catalog.work_items w ON w.id = a.work_item_id WHERE a.usage_event_id = $1`,
      [id],
    );
    expect(rows).toEqual([{ status: "resolved", number: 57 }]);
  });
});

describe("señales de resultado (D90)", () => {
  it("dos revisiones humanas sobre el mismo commit son una ronda; la del bot no cuenta", async () => {
    const at = new Date("2026-12-11T10:00:00Z");
    pr(110, "56-login-parte3", "main", {
      reviews: [
        { externalId: "R1", state: "commented", byBot: false, commitSha: "c1", submittedAt: at },
        { externalId: "R2", state: "approved", byBot: false, commitSha: "c1", submittedAt: at },
        { externalId: "R3", state: "commented", byBot: true, commitSha: "c2", submittedAt: at },
      ],
    });
    await sync();
    const row = await prRow(110);
    const { rows } = await pool.query(
      `SELECT external_id AS "externalId", by_bot AS "byBot", commit_sha AS "commitSha"
       FROM catalog.change_request_reviews WHERE change_request_id = $1`,
      [row?.id],
    );
    expect(rows).toHaveLength(3);
    expect(reviewRounds(rows)).toBe(1);
    // Solo metadatos: ni cuerpo de la revisión ni mensajes de commit.
    const columns = await pool.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'catalog' AND table_name IN ('change_request_reviews', 'change_requests',
         'change_request_checks')`,
    );
    const names = columns.rows.map((c: { column_name: string }) => c.column_name);
    expect(names.filter((n) => /body|message/.test(n))).toEqual([]);
  });

  it("un check en rojo en una head anterior cuenta como CI en rojo antes del merge", async () => {
    const check = (sha: string, conclusion: string, attempt = 1): UpstreamCheck => ({
      headSha: sha,
      kind: "workflow_run",
      externalId: `run-${sha}`,
      name: "CI",
      conclusion,
      attempt,
      completedAt: new Date("2026-12-11T11:00:00Z"),
    });
    gh.checks.set("sha-111-1", [check("sha-111-1", "failure")]);
    pr(111, "56-login-parte4", "main", { headSha: "sha-111-1" });
    await sync();
    gh.checks.set("sha-111-2", [check("sha-111-2", "success")]);
    pr(111, "56-login-parte4", "main", { headSha: "sha-111-2" });
    await sync();
    // El aviso de un check terminado relee el CI de ese SHA (D121).
    gh.checks.set("sha-111-2", [
      check("sha-111-2", "success"),
      check("sha-111-2", "action_required", 2),
    ]);
    await handle({
      kind: "checks",
      repository: PICKING,
      headSha: "sha-111-2",
      headBranch: "56-login-parte4",
    });
    const row = await prRow(111);
    const { rows } = await pool.query(
      `SELECT conclusion, attempt, completed_at AS "completedAt", head_sha
       FROM catalog.change_request_checks WHERE change_request_id = $1 ORDER BY head_sha, attempt`,
      [row?.id],
    );
    expect(
      rows.map((r: { head_sha: string; conclusion: string }) => [r.head_sha, r.conclusion]),
    ).toEqual([
      ["sha-111-1", "failure"],
      ["sha-111-2", "success"],
      ["sha-111-2", "action_required"],
    ]);
    expect(ciSignals(rows, new Date("2026-12-12T00:00:00Z"))).toEqual({
      redBeforeMerge: true,
      reruns: true,
    });
  });
});
