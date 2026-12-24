// Aceptación de P2.3c con Postgres real, un GitHub falso (puerto `CodeHost`) y un Redmine falso:
// la cadena rama → issue → tarea imputa sola (D85), el campo «Redmine» se valida contra el catálogo
// (D67, D151), los recálculos solo tocan lo afectado y respetan los días confirmados (D70), y
// renombrados, transferencias y borrados conservan el coste (D118). Webhooks firmados y
// deduplicados (D121).
import { createHmac, randomUUID } from "node:crypto";
import type pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { githubWebhookRoutes } from "../../src/integrations/github/webhook.ts";
import {
  type AttributionModule,
  createAttributionModule,
  type RecomputeScope,
} from "../../src/modules/attribution/index.ts";
import {
  type CatalogModule,
  type CodeHost,
  type CodeHostSignal,
  createCatalogLookups,
  type UpstreamIssue,
  type UpstreamRepository,
  type UpstreamTask,
  type WorkItemChange,
  type WorkTracker,
} from "../../src/modules/catalog/index.ts";
import { createPeriodsModule } from "../../src/modules/periods/index.ts";
import { postgresAuditRecorder } from "../../src/shared/audit/postgres.ts";
import { createDatabase } from "../../src/shared/db/client.ts";
import {
  type Clock,
  type Day,
  err,
  type Id,
  newId,
  ok,
  periodOf,
} from "../../src/shared/kernel/index.ts";
import { postgresSweepRecorder } from "../../src/shared/sweeps/postgres.ts";
import { testCatalogModule } from "../support/catalog.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";
import { settledUsageHistory } from "../support/usage.ts";

let testDb: TestDb | undefined;
let pool: pg.Pool;
let catalog: CatalogModule;
let attribution: AttributionModule;
let webhooks: ReturnType<typeof githubWebhookRoutes>;

// Cada test tiene su base y su GitHub falso (`beforeEach`): la sincronización recorre todos los
// repos e issues, así que nada de lo que un test cambia puede verlo otro.
const START = new Date("2026-12-14T09:00:00Z");
let now = START;
const clock: Clock = { now: () => new Date(now) };
const person = randomUUID() as Id<"Person">;
const device = randomUUID();
let session: string;

const INTERNAL = "01938000-0000-7000-8000-000000000100";
const PROJECT = randomUUID();
const SECRET = "webhook-secret-for-tests";
/** Partidas por id de tarea Redmine. */
const T: Record<string, string> = {};

// ── GitHub falso ─────────────────────────────────────────────────────────────────────────────

const PICKING: UpstreamRepository = {
  externalId: 900001,
  canonical: "github.com/acme/picking",
  defaultBranch: "main",
};
const OSIRIS: UpstreamRepository = {
  externalId: 900002,
  canonical: "github.com/acme/osiris",
  defaultBranch: "develop",
};

const gh = {
  repos: [PICKING, OSIRIS] as UpstreamRepository[],
  /** Issues por `canonical#número`. */
  issues: new Map<string, UpstreamIssue>(),
  nodes: new Map<string, string>(),
  /** Issues transferidas: `canonical#número` de antes → el de ahora. */
  moved: new Map<string, string>(),
  /** Repos de la instalación cuyo contenido la App no ve. */
  hidden: new Set<string>(),
  /** Repos cuya lectura de PRs falla. */
  failing: new Set<string>(),
};
const resetGitHub = () => {
  gh.repos = [PICKING, OSIRIS];
  gh.issues.clear();
  gh.nodes.clear();
  gh.moved.clear();
  gh.hidden.clear();
  gh.failing.clear();
};

const issue = (
  repository: UpstreamRepository,
  number: number,
  extra: Partial<UpstreamIssue> = {},
): UpstreamIssue => ({
  repository,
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
const put = (i: UpstreamIssue) => gh.issues.set(`${i.repository.canonical}#${i.number}`, i);

const fakeHost: CodeHost = {
  repositories: async () => ok([...gh.repos]),
  repository: async (id) => ok(gh.repos.find((r) => r.externalId === id) ?? null),
  issues: async (canonical, filter) => {
    if (gh.hidden.has(canonical)) return ok(null);
    const all = [...gh.issues.values()].filter((i) => i.repository.canonical === canonical);
    if ("state" in filter) return ok(all.filter((i) => i.state === "open"));
    const { since } = filter;
    return ok(since === null ? all : all.filter((i) => i.updatedAt >= since));
  },
  issue: async (canonical, number) => {
    if (gh.hidden.has(canonical)) return ok({ kind: "hidden" });
    const key = `${canonical}#${number}`;
    const found = gh.issues.get(gh.moved.get(key) ?? key);
    return ok(found ? { kind: "found", issue: found } : { kind: "gone" });
  },
  issueByNodeId: async (nodeId) => ok(gh.issues.get(gh.nodes.get(nodeId) ?? "") ?? null),
  // Las PRs se prueban en change-requests.test.ts.
  installedAt: async () => ok(new Date("2026-12-01T00:00:00Z")),
  changeRequests: async (canonical) =>
    gh.failing.has(canonical) ? err({ kind: "unavailable", reason: "HTTP 502" }) : ok([]),
  changeRequest: async () => ok(null),
  checks: async () => ok([]),
};

// ── Redmine falso: solo la consulta de una tarea ─────────────────────────────────────────────

const task = (externalId: string, projectExternalId: string): UpstreamTask => ({
  externalId,
  projectExternalId,
  name: `Tarea ${externalId}`,
  closed: false,
  assigneeExternalUser: null,
  estimatedHours: null,
});
const redmine = new Map<string, UpstreamTask>([
  // De un proyecto del catálogo, aún sin sincronizar.
  ["4600", task("4600", "10")],
  ["4700", task("4700", "10")],
  // De un proyecto sin dar de alta.
  ["7000", task("7000", "99")],
]);
/** Redmine no contesta. */
let redmineDown = false;
const fakeTracker: WorkTracker = {
  session: () => ({
    task: async (id) => {
      if (redmineDown) return err({ kind: "unavailable", reason: "HTTP 503" });
      const t = redmine.get(id);
      return ok(t ? { kind: "found", task: t } : { kind: "gone" });
    },
    projects: async () => ok([]),
    members: async () => ok([]),
    tasks: async () => ok([]),
    timeEntries: async () => ok([]),
    ownTimeEntries: async () => ok([]),
  }),
};

// ── Datos ────────────────────────────────────────────────────────────────────────────────────

const addChargeCode = async (externalId: string, status = "open") => {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO catalog.charge_codes (id, project_id, name, status, synced_at)
     VALUES ($1, $2, $3, $4, now())`,
    [id, PROJECT, `Tarea ${externalId}`, status],
  );
  await pool.query(
    `INSERT INTO catalog.external_refs (id, entity_type, entity_id, system, kind, external_id)
     VALUES ($1, 'charge_code', $2, 'redmine', 'issue', $3)`,
    [randomUUID(), id, externalId],
  );
  T[externalId] = id;
  return id;
};

const addEvent = async (e: { at: string; branch: string; repo?: string }) => {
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
      e.repo ?? "github.com/acme/picking",
      e.branch,
    ],
  );
  return id;
};

const attributionOf = async (id: string) =>
  (
    await pool.query(
      "SELECT status, charge_code_id, work_item_id FROM attribution.attributions WHERE usage_event_id = $1",
      [id],
    )
  ).rows[0] as
    | { status: string; charge_code_id: string | null; work_item_id: string | null }
    | undefined;

const workItem = async (repo: UpstreamRepository, number: number) =>
  (
    await pool.query(
      `SELECT w.* FROM catalog.work_items w JOIN catalog.repositories r ON r.id = w.repository_id
       WHERE r.github_id = $1 AND w.number = $2`,
      [repo.externalId, number],
    )
  ).rows[0] as
    | {
        id: string;
        charge_code_id: string | null;
        charge_code_error: string | null;
        charge_code_ref: string | null;
        type: string | null;
        labels: string[];
        deleted_at: Date | null;
      }
    | undefined;

const changes: WorkItemChange[] = [];

const sync = async () => {
  const r = await catalog.code.sync?.();
  if (!r?.ok) throw new Error(`sync: ${JSON.stringify(r)}`);
  return r.value;
};

const post = (event: string, payload: unknown, delivery = randomUUID(), secret = SECRET) => {
  const body = JSON.stringify(payload);
  return webhooks.request("/", {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      "x-github-event": event,
      "x-github-delivery": delivery,
      "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
    },
  });
};
const ghRepo = (r: UpstreamRepository) => ({
  id: r.externalId,
  full_name: r.canonical.slice("github.com/".length),
  default_branch: r.defaultBranch,
});

/** Usos del test por nombre. */
const E = {} as Record<string, string>;

/**
 * Los usos de la primera pasada, ya barridos «Sin tarea», y la primera sincronización: el punto
 * de partida de los tests que cambian algo después. El 9 está confirmado (sin usos aún): el uso
 * que llega después nace congelado y no se moverá (D70).
 */
const ingestUses = async () => {
  expect((await attribution.confirmDay(person, "2026-12-09" as Day)).ok).toBe(true);
  E.linked = await addEvent({ at: "2026-12-10T10:00:00Z", branch: "pantalla-login" });
  E.i60 = await addEvent({ at: "2026-12-10T10:05:00Z", branch: "60-exportar" });
  E.i60confirmed = await addEvent({ at: "2026-12-09T10:00:00Z", branch: "60-exportar" });
  E.i61 = await addEvent({ at: "2026-12-10T10:10:00Z", branch: "61-x" });
  E.i62 = await addEvent({ at: "2026-12-10T10:15:00Z", branch: "62-x" });
  E.i63 = await addEvent({ at: "2026-12-10T10:20:00Z", branch: "feat/63-x" });
  E.i64 = await addEvent({ at: "2026-12-10T10:25:00Z", branch: "64-x" });
  E.i65 = await addEvent({ at: "2026-12-10T10:30:00Z", branch: "65-x" });
  await attribution.sweep();
};
const baseline = async () => {
  await ingestUses();
  await sync();
};

beforeEach(async () => {
  now = START;
  redmineDown = false;
  resetGitHub();
  for (const k of Object.keys(T)) delete T[k];
  for (const k of Object.keys(E)) delete E[k];
  changes.length = 0;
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
    tracker: {
      source: fakeTracker,
      keys: {
        usable: async () => [{ personId: person, secret: "k" }],
        markInvalid: async () => {},
        personsByTrackerUser: async () => new Map(),
      },
    },
    // Como el worker: cada cambio encola un recálculo; aquí se ejecuta ya.
    workItemsChanged: async (change) => {
      changes.push(change);
      await attribution.recompute(change as unknown as RecomputeScope);
    },
  });
  webhooks = githubWebhookRoutes({
    secret: SECRET,
    clock,
    record: catalog.code.recordDelivery,
    forget: catalog.code.forgetDelivery,
    enqueue: async (signal: CodeHostSignal) => {
      const r = await catalog.code.handle?.(signal);
      return r?.ok ?? false;
    },
  });
  session = randomUUID();
  await pool.query(
    `INSERT INTO usage.sessions (id, device_id, tool_kind, external_id, started_at, last_event_at)
     VALUES ($1, $2, 'claude_code', 's1', now(), now())`,
    [session, device],
  );
  await pool.query(
    "INSERT INTO catalog.projects (id, client_id, name) VALUES ($1, $2, 'Picking')",
    [PROJECT, INTERNAL],
  );
  await pool.query(
    `INSERT INTO catalog.external_refs (id, entity_type, entity_id, system, kind, external_id)
     VALUES ($1, 'project', $2, 'redmine', 'project', '10')`,
    [randomUUID(), PROJECT],
  );
  await addChargeCode("4521");
  await addChargeCode("4522", "closed");

  put(
    issue(PICKING, 56, {
      linkedBranches: ["pantalla-login"],
      chargeCodeRefs: ["4521"],
      type: "Feature",
      labels: ["frontend"],
      reopened: [{ externalId: "RE_1", at: new Date("2026-12-12T09:30:00Z") }],
    }),
  );
  put(issue(PICKING, 60));
  put(issue(PICKING, 61, { chargeCodeRefs: ["9999"] }));
  put(issue(PICKING, 62, { chargeCodeRefs: ["4522"] }));
  put(issue(PICKING, 63, { chargeCodeRefs: ["7000"] }));
  put(issue(PICKING, 64, { chargeCodeRefs: ["4600"] }));
  put(issue(PICKING, 65, { chargeCodeRefs: ["4521", "4600"] }));
});

afterEach(async () => {
  await stopTestDb(testDb);
});

describe("catalog.syncGithub", () => {
  it("con los usos ya ingeridos, la primera pasada los imputa por rama → issue → tarea", async () => {
    // No se puede confirmar un día con usos «Sin tarea» (P2.4a1): `ingestUses` confirma el 9
    // antes de que lleguen. Antes de GitHub, todo «Sin tarea» (como en producción tras
    // server-v0.12.0).
    await ingestUses();
    expect(await attributionOf(E.linked as string)).toMatchObject({ status: "unresolved" });

    const r = await sync();
    expect(r).toMatchObject({ repositories: 2, issues: 7, created: 7 });

    const i56 = await workItem(PICKING, 56);
    expect(i56).toMatchObject({
      charge_code_id: T["4521"],
      charge_code_error: null,
      charge_code_ref: "4521",
      type: "Feature",
      labels: ["frontend"],
    });
    // Rama vinculada con campo «Redmine» válido → esa tarea y esa issue.
    expect(await attributionOf(E.linked as string)).toEqual({
      status: "resolved",
      charge_code_id: T["4521"],
      work_item_id: i56?.id,
    });
    // Issue sin campo: con issue, sin tarea.
    expect(await attributionOf(E.i60 as string)).toMatchObject({
      status: "unresolved",
      work_item_id: (await workItem(PICKING, 60))?.id,
    });
    // Id inexistente, tarea cerrada, proyecto sin dar de alta y conflicto: aviso y no imputa.
    expect(await workItem(PICKING, 61)).toMatchObject({
      charge_code_id: null,
      charge_code_error: "not_found",
    });
    expect(await workItem(PICKING, 62)).toMatchObject({
      charge_code_id: T["4522"],
      charge_code_error: "closed",
    });
    expect(await workItem(PICKING, 63)).toMatchObject({
      charge_code_id: null,
      charge_code_error: "unknown_project",
    });
    expect(await workItem(PICKING, 65)).toMatchObject({
      charge_code_id: null,
      charge_code_error: "conflict",
    });
    for (const id of [E.i61, E.i62, E.i63, E.i65]) {
      expect((await attributionOf(id as string))?.status).toBe("unresolved");
    }
    // Tarea de un proyecto del catálogo que aún no se había sincronizado: se da de alta y se imputa.
    const i64 = await workItem(PICKING, 64);
    expect(i64?.charge_code_error).toBeNull();
    expect(await attributionOf(E.i64 as string)).toMatchObject({
      status: "resolved",
      charge_code_id: i64?.charge_code_id,
    });
    // Repos con id estable y rama por defecto (D75, D118); reaperturas de la timeline (D121).
    const repos = await pool.query(
      "SELECT github_id::int AS github_id, canonical, default_branch FROM catalog.repositories ORDER BY github_id",
    );
    expect(repos.rows).toEqual([
      { github_id: 900001, canonical: "github.com/acme/picking", default_branch: "main" },
      { github_id: 900002, canonical: "github.com/acme/osiris", default_branch: "develop" },
    ]);
    const reopened = await pool.query("SELECT kind FROM catalog.work_item_events");
    expect(reopened.rows).toEqual([{ kind: "reopened" }]);
    // Issues nuevas: un recálculo por repo, no uno por issue.
    expect(changes.filter((c) => c.kind === "issues")).toHaveLength(1);
  });

  it("repetirla no duplica nada ni recalcula", async () => {
    await sync();
    changes.length = 0;
    const r = await sync();
    expect(r).toMatchObject({ created: 0, recomputes: 0 });
    const n = await pool.query("SELECT count(*)::int AS n FROM catalog.work_items");
    expect(n.rows[0].n).toBe(7);
  });

  it("rellenar el campo de una issue sin tarea resuelve sus usos no confirmados", async () => {
    await baseline();
    changes.length = 0;
    put(issue(PICKING, 60, { chargeCodeRefs: ["4521"] }));
    await sync();
    expect(changes).toEqual([{ kind: "work_items", ids: [(await workItem(PICKING, 60))?.id] }]);
    expect(await attributionOf(E.i60 as string)).toMatchObject({
      status: "resolved",
      charge_code_id: T["4521"],
    });
    // El día confirmado no se mueve (D70).
    expect(await attributionOf(E.i60confirmed as string)).toMatchObject({ status: "unresolved" });
  });

  it("cambiar el campo recalcula sus consumos no confirmados", async () => {
    await baseline();
    put(issue(PICKING, 60, { chargeCodeRefs: ["4521"] }));
    await sync();
    expect(await attributionOf(E.i60 as string)).toMatchObject({ charge_code_id: T["4521"] });
    put(issue(PICKING, 60, { chargeCodeRefs: ["4600"] }));
    await sync();
    // La partida de la 4600 la dio de alta la primera pasada (issue #64).
    const t4600 = (await workItem(PICKING, 64))?.charge_code_id;
    expect(t4600).toBeTruthy();
    expect(await attributionOf(E.i60 as string)).toMatchObject({ charge_code_id: t4600 });
  });

  it("un id que no casaba se enlaza solo cuando su tarea entra en el catálogo", async () => {
    await baseline();
    await addChargeCode("7000");
    await sync();
    expect(await workItem(PICKING, 63)).toMatchObject({
      charge_code_id: T["7000"],
      charge_code_error: null,
    });
    expect(await attributionOf(E.i63 as string)).toMatchObject({
      status: "resolved",
      charge_code_id: T["7000"],
    });
  });
});

describe("pasada cortada (D119, D151)", () => {
  it("si falla el repo siguiente, los usos de una issue que cambió de tarea van a la nueva", async () => {
    await baseline();
    const other = await addChargeCode("4530");
    put(issue(PICKING, 56, { linkedBranches: ["pantalla-login"], chargeCodeRefs: ["4530"] }));
    gh.failing.add(OSIRIS.canonical);
    expect(await catalog.code.sync?.()).toEqual({
      ok: false,
      error: { kind: "unavailable", reason: "HTTP 502" },
    });
    expect(await attributionOf(E.linked as string)).toMatchObject({
      status: "resolved",
      charge_code_id: other,
    });
    const run = await pool.query(
      "SELECT error FROM shared.sweep_runs WHERE job = 'catalog.syncGithub'",
    );
    expect(run.rows).toEqual([{ error: "HTTP 502" }]);
    // La repetición ya no lo ve como un cambio.
    changes.length = 0;
    gh.failing.clear();
    await sync();
    expect(changes).toEqual([]);
  });

  it("sin nada guardado, no recalcula", async () => {
    await baseline();
    changes.length = 0;
    gh.failing.add(OSIRIS.canonical);
    expect((await catalog.code.sync?.())?.ok).toBe(false);
    expect(changes).toEqual([]);
  });
});

describe("issues que dejan de estar abiertas sin que llegue su webhook (D118, D121)", () => {
  it("una borrada se marca en la siguiente pasada, conserva sus usos y no se vuelve a pedir", async () => {
    await baseline();
    const i62 = await workItem(PICKING, 62);
    gh.issues.delete("github.com/acme/picking#62");
    expect(await sync()).toMatchObject({ missing: 1 });
    expect((await workItem(PICKING, 62))?.deleted_at).toEqual(now);
    expect(await attributionOf(E.i62 as string)).toMatchObject({ work_item_id: i62?.id });
    expect(await sync()).toMatchObject({ missing: 0 });
  });

  // La API real no la da por su número en GraphQL; el cliente la encuentra por REST
  // (github-acl.test.ts). OSIRIS primero: su lista trae la issue antes de que toque leer PICKING.
  it("una transferida sigue siendo la misma, aunque el destino se lea antes que el origen", async () => {
    gh.repos = [OSIRIS, PICKING];
    await baseline();
    const before = await workItem(PICKING, 56);
    const old = gh.issues.get("github.com/acme/picking#56") as UpstreamIssue;
    gh.issues.delete("github.com/acme/picking#56");
    gh.moved.set("github.com/acme/picking#56", "github.com/acme/osiris#12");
    put({ ...old, repository: OSIRIS, number: 12 });
    expect(await sync()).toMatchObject({ missing: 1, created: 0 });
    expect(await workItem(OSIRIS, 12)).toMatchObject({ id: before?.id, deleted_at: null });
    expect(await workItem(PICKING, 56)).toBeUndefined();
    expect(await attributionOf(E.linked as string)).toMatchObject({
      work_item_id: before?.id,
      charge_code_id: T["4521"],
    });
    expect(await sync()).toMatchObject({ missing: 0, created: 0 });
  });

  it("un repo que la App no ve no cambia, y al volver a verlo se lee lo que cambió", async () => {
    await baseline();
    const stored = async () =>
      (
        await pool.query(
          `SELECT w.number, w.state, w.deleted_at, r.issues_synced_at, r.change_requests_synced_at
           FROM catalog.work_items w JOIN catalog.repositories r ON r.id = w.repository_id
           ORDER BY w.number`,
        )
      ).rows;
    const before = await stored();
    gh.hidden.add(PICKING.canonical);
    now = new Date("2026-12-14T12:00:00Z");
    expect(await sync()).toMatchObject({ hiddenRepositories: 1, missing: 0 });
    // El aviso de una de sus issues tampoco la da por borrada.
    await post("issues", {
      action: "edited",
      issue: { number: 60 },
      repository: ghRepo(PICKING),
    });
    expect(await stored()).toEqual(before);

    put(issue(PICKING, 60, { state: "closed", closedAt: now }));
    gh.hidden.clear();
    now = new Date("2026-12-14T15:00:00Z");
    expect(await sync()).toMatchObject({ hiddenRepositories: 0 });
    expect((await stored()).find((w) => w.number === 60)).toMatchObject({ state: "closed" });
  });

  it("un repo que se ve y no tiene issues abiertas sí las da por borradas", async () => {
    await baseline();
    gh.issues.clear();
    expect(await sync()).toMatchObject({ missing: 7, hiddenRepositories: 0 });
    const alive = await pool.query("SELECT 1 FROM catalog.work_items WHERE deleted_at IS NULL");
    expect(alive.rowCount).toBe(0);
  });
});

describe("campo «Redmine» con Redmine caído (D153)", () => {
  const NO_VALUE = { charge_code_id: null, charge_code_error: null, charge_code_ref: null };

  it("una issue nueva no queda como «no existe» y se enlaza en la siguiente pasada", async () => {
    redmineDown = true;
    await baseline();
    // La 4521 está en el catálogo: no hay que preguntar.
    expect(await workItem(PICKING, 56)).toMatchObject({ charge_code_id: T["4521"] });
    expect(await workItem(PICKING, 64)).toMatchObject(NO_VALUE);
    expect(await workItem(PICKING, 61)).toMatchObject(NO_VALUE);
    redmineDown = false;
    await sync();
    const i64 = await workItem(PICKING, 64);
    expect(i64).toMatchObject({ charge_code_error: null, charge_code_ref: "4600" });
    expect(await attributionOf(E.i64 as string)).toMatchObject({
      status: "resolved",
      charge_code_id: i64?.charge_code_id,
    });
    // La que de verdad no existe se sabe ahora.
    expect(await workItem(PICKING, 61)).toMatchObject({ charge_code_error: "not_found" });
  });

  it("si cambia el valor, la issue sigue con su tarea hasta que Redmine contesta", async () => {
    await sync();
    redmineDown = true;
    put(issue(PICKING, 56, { chargeCodeRefs: ["7000"] }));
    await sync();
    expect(await workItem(PICKING, 56)).toMatchObject({
      charge_code_id: T["4521"],
      charge_code_error: null,
      charge_code_ref: "4521",
    });
    redmineDown = false;
    await sync();
    expect(await workItem(PICKING, 56)).toMatchObject({
      charge_code_id: null,
      charge_code_error: "unknown_project",
      charge_code_ref: "7000",
    });
  });

  it("una issue cerrada, que no se relee en cada pasada, también se vuelve a preguntar", async () => {
    const closed = { state: "closed", closedAt: START, updatedAt: START } as const;
    put(issue(PICKING, 60, closed));
    await sync();
    now = new Date("2026-12-14T12:00:00Z");
    await sync();
    // El campo se rellena en el Project: no cambia la fecha de la issue.
    redmineDown = true;
    put(issue(PICKING, 60, { ...closed, chargeCodeRefs: ["4700"] }));
    gh.nodes.set("I_node_60", "github.com/acme/picking#60");
    await post("projects_v2_item", {
      action: "edited",
      projects_v2_item: { content_type: "Issue", content_node_id: "I_node_60" },
    });
    expect(await workItem(PICKING, 60)).toMatchObject(NO_VALUE);
    // Otra pasada con Redmine aún caído no la pierde.
    now = new Date("2026-12-14T12:15:00Z");
    await sync();
    expect(await workItem(PICKING, 60)).toMatchObject(NO_VALUE);
    redmineDown = false;
    now = new Date("2026-12-14T12:30:00Z");
    await sync();
    expect(await workItem(PICKING, 60)).toMatchObject({
      charge_code_error: null,
      charge_code_ref: "4700",
    });
  });
});

describe("webhooks (D121)", () => {
  it("sin firma válida, 401; un evento sin interés, 204", async () => {
    const bad = await post("issues", { action: "opened" }, randomUUID(), "otro-secreto-cualquiera");
    expect(bad.status).toBe(401);
    expect((await post("star", { action: "created" })).status).toBe(204);
  });

  it("una issue nueva entra por el webhook y un aviso repetido no duplica", async () => {
    await sync();
    put(issue(PICKING, 70, { chargeCodeRefs: ["4521"] }));
    const payload = { action: "opened", issue: { number: 70 }, repository: ghRepo(PICKING) };
    const delivery = randomUUID();
    E.i70 = await addEvent({ at: "2026-12-11T10:00:00Z", branch: "70-x" });
    await attribution.sweep();
    expect((await post("issues", payload, delivery)).status).toBe(202);
    expect(await attributionOf(E.i70 as string)).toMatchObject({
      status: "resolved",
      charge_code_id: T["4521"],
    });
    changes.length = 0;
    const again = await post("issues", payload, delivery);
    expect(await again.json()).toEqual({ status: "duplicate" });
    expect(changes).toEqual([]);
    const n = await pool.query(
      "SELECT count(*)::int AS n FROM catalog.work_items WHERE number = 70",
    );
    expect(n.rows[0].n).toBe(1);
  });

  it("rama creada: guarda su fecha y ve a tiempo el vínculo de una issue abierta (F027)", async () => {
    await sync();
    E.unnamed = await addEvent({ at: "2026-12-11T11:00:00Z", branch: "arreglo-sin-numero" });
    await attribution.sweep();
    put(issue(PICKING, 71, { linkedBranches: ["arreglo-sin-numero"], chargeCodeRefs: ["4521"] }));
    const res = await post("create", {
      ref: "arreglo-sin-numero",
      ref_type: "branch",
      repository: ghRepo(PICKING),
    });
    expect(res.status).toBe(202);
    const branch = await pool.query("SELECT created_at FROM catalog.branches WHERE name = $1", [
      "arreglo-sin-numero",
    ]);
    expect(branch.rows[0].created_at).toEqual(now);
    expect(await attributionOf(E.unnamed as string)).toMatchObject({
      status: "resolved",
      work_item_id: (await workItem(PICKING, 71))?.id,
    });
  });

  it("campo editado en el Project: relee la issue por su id global", async () => {
    await baseline();
    gh.nodes.set("I_node_61", "github.com/acme/picking#61");
    put(issue(PICKING, 61, { chargeCodeRefs: ["4521"] }));
    const res = await post("projects_v2_item", {
      action: "edited",
      projects_v2_item: { content_type: "Issue", content_node_id: "I_node_61" },
    });
    expect(res.status).toBe(202);
    expect(await attributionOf(E.i61 as string)).toMatchObject({ charge_code_id: T["4521"] });
  });

  it("un uso con el origin de antes de renombrar el repo se imputa igual (D118)", async () => {
    await sync();
    const renamed = { ...PICKING, canonical: "github.com/acme/picking-app" };
    gh.repos = [renamed, OSIRIS];
    for (const [key, i] of [...gh.issues]) {
      if (i.repository.externalId !== PICKING.externalId) continue;
      gh.issues.delete(key);
      put({ ...i, repository: renamed });
    }
    expect(
      (await post("repository", { action: "renamed", repository: ghRepo(renamed) })).status,
    ).toBe(202);
    const repo = await pool.query(
      "SELECT canonical, aliases FROM catalog.repositories WHERE github_id = 900001",
    );
    expect(repo.rows[0]).toEqual({
      canonical: "github.com/acme/picking-app",
      aliases: ["github.com/acme/picking"],
    });
    const old = await addEvent({ at: "2026-12-11T12:00:00Z", branch: "pantalla-login" });
    const fresh = await addEvent({
      at: "2026-12-11T12:05:00Z",
      branch: "pantalla-login",
      repo: "github.com/acme/picking-app",
    });
    await attribution.sweep();
    const i56 = (await workItem(PICKING, 56))?.id;
    expect(await attributionOf(old)).toMatchObject({
      charge_code_id: T["4521"],
      work_item_id: i56,
    });
    expect(await attributionOf(fresh)).toMatchObject({
      charge_code_id: T["4521"],
      work_item_id: i56,
    });
  });

  it("una issue transferida conserva su coste: mismo work item, el número viejo es alias", async () => {
    await sync();
    const before = await workItem(PICKING, 56);
    E.i56num = await addEvent({ at: "2026-12-11T13:00:00Z", branch: "56-login" });
    await attribution.sweep();
    expect(await attributionOf(E.i56num as string)).toMatchObject({ work_item_id: before?.id });

    const moved = { ...(gh.issues.get("github.com/acme/picking#56") as UpstreamIssue) };
    gh.issues.delete("github.com/acme/picking#56");
    put({ ...moved, repository: OSIRIS, number: 12 });
    const res = await post("issues", {
      action: "transferred",
      issue: { number: 56 },
      repository: ghRepo(PICKING),
      changes: { new_issue: { number: 12 }, new_repository: ghRepo(OSIRIS) },
    });
    expect(res.status).toBe(202);
    expect((await workItem(OSIRIS, 12))?.id).toBe(before?.id);
    expect(await workItem(PICKING, 56)).toBeUndefined();
    // El recálculo del work item vuelve a resolver el uso por su número viejo: misma issue.
    expect(await attributionOf(E.i56num as string)).toMatchObject({
      work_item_id: before?.id,
      charge_code_id: T["4521"],
    });
    const fresh = await addEvent({ at: "2026-12-11T13:30:00Z", branch: "56-login" });
    await attribution.sweep();
    expect(await attributionOf(fresh)).toMatchObject({ work_item_id: before?.id });
  });

  it("una issue borrada conserva sus usos", async () => {
    await baseline();
    const i62 = await workItem(PICKING, 62);
    gh.issues.delete("github.com/acme/picking#62");
    const res = await post("issues", {
      action: "deleted",
      issue: { number: 62 },
      repository: ghRepo(PICKING),
    });
    expect(res.status).toBe(202);
    expect((await workItem(PICKING, 62))?.deleted_at).toEqual(now);
    await attribution.recompute({ kind: "work_items", ids: [i62?.id as never] });
    expect(await attributionOf(E.i62 as string)).toMatchObject({ work_item_id: i62?.id });
  });

  it("un aviso que no se pudo encolar no cuenta como recibido", async () => {
    const failing = githubWebhookRoutes({
      secret: SECRET,
      clock,
      record: catalog.code.recordDelivery,
      forget: catalog.code.forgetDelivery,
      enqueue: async () => false,
    });
    const body = JSON.stringify({ ref: "x", ref_type: "branch", repository: ghRepo(OSIRIS) });
    const delivery = randomUUID();
    const res = await failing.request("/", {
      method: "POST",
      body,
      headers: {
        "x-github-event": "create",
        "x-github-delivery": delivery,
        "x-hub-signature-256": `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`,
      },
    });
    expect(res.status).toBe(503);
    const kept = await pool.query(
      "SELECT 1 FROM catalog.webhook_deliveries WHERE delivery_id = $1",
      [delivery],
    );
    expect(kept.rowCount).toBe(0);
  });

  it("un repo borrado y creado otro con el mismo nombre no rompe la sincronización", async () => {
    await sync();
    now = new Date("2026-12-14T09:30:00Z");
    const reborn = { ...OSIRIS, externalId: 900003 };
    for (const [key, i] of [...gh.issues]) {
      if (i.repository.externalId === OSIRIS.externalId) gh.issues.delete(key);
    }
    gh.repos = gh.repos.filter((r) => r.externalId !== OSIRIS.externalId).concat(reborn);
    await sync();
    const rows = await pool.query(
      `SELECT github_id::int AS github_id, canonical, aliases FROM catalog.repositories
       WHERE github_id IN (900002, 900003) ORDER BY github_id`,
    );
    expect(rows.rows).toEqual([
      {
        github_id: 900002,
        canonical: "github.com/acme/osiris#900002",
        aliases: ["github.com/acme/osiris"],
      },
      { github_id: 900003, canonical: "github.com/acme/osiris", aliases: [] },
    ]);
  });
});
