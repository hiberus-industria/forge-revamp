// Aceptación de P2.3a1 con Postgres real y un Redmine falso servido desde los fixtures de la ACL:
// clave de Redmine (D120), candidatos, clientes y proyectos (D86, D147), y `catalog.syncRedmine`
// con tareas cerradas, borradas y movidas, miembros y horas que desaparecen (D119) y lecturas a
// medias que no borran nada.
import { randomBytes } from "node:crypto";
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import type pg from "pg";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { keycloakIdentityProvider } from "../../src/integrations/keycloak/jwt-identity-provider.ts";
import { redmineAccounts, redmineTracker } from "../../src/integrations/redmine/client.ts";
import { buildApp } from "../../src/main/app.ts";
import type { CatalogModule } from "../../src/modules/catalog/index.ts";
import { createIdentityModule, createTrackerKeyStore } from "../../src/modules/identity/index.ts";
import { createReportingModule } from "../../src/modules/reporting/index.ts";
import { createUsageModule } from "../../src/modules/usage/index.ts";
import { postgresAuditRecorder } from "../../src/shared/audit/postgres.ts";
import { parseKeyRing } from "../../src/shared/crypto/key-ring.ts";
import { createDatabase } from "../../src/shared/db/client.ts";
import { type Clock, workCalendar } from "../../src/shared/kernel/index.ts";
import { createLogger } from "../../src/shared/logging/logger.ts";
import { testCatalogModule } from "../support/catalog.ts";
import {
  ANA_KEY,
  type FakeRedmineState,
  fakeRedmineFetch,
  fakeRedmineState,
} from "../support/fake-redmine.ts";
import { emptyDistributionModule } from "../support/fake-release.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";
import { testPricingModule } from "../support/pricing.ts";
import { testTimesheetsModule } from "../support/timesheets.ts";

const ISSUER = "https://keycloak.test/realms/hiberus";
const AUDIENCE = "forge-api";
const BASE = "https://redmine.test";
const INTERNAL = "01938000-0000-7000-8000-000000000100";

let testDb: TestDb | undefined;
let pool: pg.Pool;
let app: ReturnType<typeof buildApp>;
let catalog: CatalogModule;
let tokens: Record<"manager" | "ana", string>;
let state: FakeRedmineState;
const syncRequests: string[] = [];
const changedCodes: string[][] = [];

const START = new Date("2026-12-11T10:00:00Z");
let now = START;
const clock: Clock = { now: () => new Date(now) };
let jwk: JWK;
let sign: (sub: string, role: string) => Promise<string>;

// Solo lectura: las claves del JWT.
beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256" };
  sign = (sub, role) =>
    new SignJWT({
      sub,
      email: `${sub}@hiberus.com`,
      name: sub,
      resource_access: { [AUDIENCE]: { roles: [role] } },
    })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setExpirationTime("10m")
      .sign(privateKey);
});

// El catálogo (clientes, proyectos, candidatos) es uno para todo el equipo: cada test parte de
// una base y un Redmine falso propios y crea lo que necesita (`withAnaKey`, `withProjects`…).
beforeEach(async () => {
  now = START;
  syncRequests.length = 0;
  changedCodes.length = 0;
  testDb = await startTestDb();
  pool = testDb.pool;
  const db = createDatabase(pool);
  const audit = postgresAuditRecorder(db, clock);
  state = fakeRedmineState();
  const fetch = fakeRedmineFetch(state, { pageSize: 2 });
  const ringResult = parseKeyRing(`1:${randomBytes(32).toString("base64")}`);
  if (!ringResult.ok) throw new Error(ringResult.error);
  const ring = ringResult.value;
  const keyStore = createTrackerKeyStore({ db, ring, clock, onUnreadable: () => {} });
  catalog = testCatalogModule({
    db,
    audit,
    clock,
    requestSync: async () => {
      syncRequests.push("sync");
    },
    chargeCodesChanged: async (ids) => {
      changedCodes.push([...ids]);
    },
    tracker: {
      source: redmineTracker({ baseUrl: BASE, fetch, sleep: async () => {} }),
      keys: {
        usable: () => keyStore.usable(),
        markInvalid: (p) => keyStore.markInvalid(p),
        personsByTrackerUser: async () =>
          new Map([...(await keyStore.personsByTrackerUser())].map(([u, p]) => [String(u), p])),
      },
    },
  });
  const pricing = testPricingModule({ db, audit });
  tokens = {
    manager: await sign("marta.lopez", "forge-manager"),
    ana: await sign("ana.garcia", "forge-user"),
  };
  const identity = createIdentityModule({
    db,
    calendar: workCalendar([]),
    audit,
    clock,
    minCliVersion: "0.0.0",
    catalogPending: async () =>
      (await pricing.pendingAliases()) + (await catalog.undecidedProjects()),
    identityProvider: keycloakIdentityProvider({
      issuer: ISSUER,
      audience: AUDIENCE,
      keys: createLocalJWKSet({ keys: [jwk] }),
    }),
    tracker: {
      ring,
      accounts: redmineAccounts({ baseUrl: BASE, fetch }),
      onSaved: () => syncRequests.push("key"),
    },
  });
  app = buildApp({
    logger: createLogger("forge-api", "silent"),
    cliConfig: { issuer: ISSUER, clientId: "forge-cli" },
    webConfig: { issuer: ISSUER, clientId: "forge-web" },
    spa: null,
    identity,
    usage: createUsageModule({ db, devices: identity.devices, audit, clock }),
    pricing,
    catalog,
    reporting: createReportingModule({
      db,
      calendar: workCalendar([]),
      clock,
      personExists: identity.personExists,
      pendingDays: async () => ({ unconfirmed: [], rejected: [] }),
    }),
    timesheets: testTimesheetsModule({ db, audit }).timesheets,
    distribution: emptyDistributionModule(),
  });
}, 180_000);

afterEach(async () => {
  await stopTestDb(testDb);
});

const json = async <T>(res: Response): Promise<T> => (await res.json()) as T;
type Items<T> = { items: T[] };
type ClientView = {
  id: string;
  name: string;
  internal: boolean;
  archived: boolean;
  projects: number;
};
type ProjectView = {
  id: string;
  clientId: string;
  redmineProjectId: number;
  archived: boolean;
  redmineClosed: boolean;
};
type Candidate = {
  redmineProjectId: number;
  name: string;
  dismissed: boolean;
  lastHoursOn: string | null;
  recentHours: boolean;
};

const call = (path: string, who: "manager" | "ana", init: RequestInit = {}) =>
  app.request(path, {
    ...init,
    headers: {
      authorization: `Bearer ${tokens[who]}`,
      "content-type": "application/json",
      ...init.headers,
    },
  });
const send = (path: string, who: "manager" | "ana", method: string, body: unknown) =>
  call(path, who, { method, body: JSON.stringify(body) });

const sync = async () => {
  const result = await catalog.sync?.();
  if (!result) throw new Error("sin sincronización");
  return result;
};

const catalogCounter = async () =>
  (await json<{ counters: { catalog: number } }>(await call("/v1/me", "manager"))).counters.catalog;

const one = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) =>
  (await pool.query<T>(sql, params)).rows;

/** Ana guarda su clave de Redmine (usuario 57, ve los proyectos 412, 418 y 433). */
const withAnaKey = async () => {
  const res = await send("/v1/me/credentials/redmine", "ana", "PUT", { apiKey: ANA_KEY });
  expect(res.status).toBe(200);
};

/**
 * Sincroniza los candidatos con horas de Ana en 412 (fixture, 9 de diciembre), 418 hace 9 días y
 * 433 hace más de 60: 412 y 418 quedan por decidir.
 */
const syncCandidates = async () => {
  const extra = [
    { id: 99001, project: { id: 418 }, user: { id: 57 }, hours: 1, spent_on: "2026-12-02" },
    { id: 99002, project: { id: 433 }, user: { id: 57 }, hours: 1, spent_on: "2026-09-01" },
  ];
  state.entries.push(...extra);
  const result = await sync();
  state.entries = state.entries.filter((e) => e.id < 99000);
  return result;
};

const createClient = async (name: string) => {
  const res = await send("/v1/clients", "manager", "POST", { name });
  expect(res.status).toBe(201);
  return json<ClientView>(res);
};

/** Clave de Ana, candidatos y el catálogo: 412 en el cliente VW y 433 en el interno. */
const withProjects = async () => {
  await withAnaKey();
  await syncCandidates();
  const vw = await createClient("VW");
  for (const [redmineProjectId, clientId] of [
    [412, vw.id],
    [433, INTERNAL],
  ] as const) {
    const res = await send("/v1/projects", "manager", "POST", { redmineProjectId, clientId });
    expect(res.status).toBe(201);
  }
  return { vw };
};

/** `withProjects` y una primera sincronización con una cuarta tarea, 4524, en 412. */
const withSyncedIssues = async () => {
  await withProjects();
  const base = state.issues.get(4521);
  state.issues.set(4524, { ...structuredClone(base), id: 4524, subject: "QA" } as never);
  const result = await sync();
  if (!result.ok) throw new Error(result.error.reason);
  return result;
};

describe("clave de Redmine (D120)", () => {
  it("una clave cuyo email no es el de la persona → 422 y no se guarda", async () => {
    const res = await send("/v1/me/credentials/redmine", "manager", "PUT", { apiKey: ANA_KEY });
    expect(res.status).toBe(422);
    expect((await call("/v1/me/credentials/redmine", "manager")).status).toBe(404);
  });

  it("una cuenta que oculta su email → 422 que dice cómo mostrarlo", async () => {
    const hidden = "h".repeat(40);
    state.users.set(hidden, { id: 58, login: "ana.oculta" });
    const res = await send("/v1/me/credentials/redmine", "ana", "PUT", { apiKey: hidden });
    state.users.delete(hidden);
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({
      title: "Redmine no muestra el email de tu cuenta",
      detail: expect.stringContaining("Ocultar mi dirección de correo"),
    });
  });

  it("una clave que Redmine rechaza → 422", async () => {
    const res = await send("/v1/me/credentials/redmine", "ana", "PUT", { apiKey: "x".repeat(40) });
    expect(res.status).toBe(422);
  });

  it("la propia: se guarda cifrada, fija el usuario de Redmine y pide sincronizar", async () => {
    const settings = async () =>
      (await json<{ counters: { settings: number } }>(await call("/v1/me", "ana"))).counters
        .settings;
    const redmineStep = async () =>
      (await json<{ onboarding: { steps: { redmine: boolean } } }>(await call("/v1/me", "ana")))
        .onboarding.steps.redmine;
    // Sin clave, Ajustes cuenta uno (09 § Yo) y Primeros pasos tiene «Conecta Redmine» pendiente.
    expect(await settings()).toBe(1);
    expect(await redmineStep()).toBe(false);
    // `forge setup` la guarda con este mismo PUT: el paso sale hecho venga de donde venga (D169).
    const res = await send("/v1/me/credentials/redmine", "ana", "PUT", { apiKey: ANA_KEY });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({
      login: "ana.garcia",
      last4: "4567",
      invalid: false,
      lastExportAt: null,
    });
    expect(await settings()).toBe(0);
    expect(await redmineStep()).toBe(true);
    const [row] = await one<{ secret: Buffer; user: number }>(
      `SELECT c.secret_ciphertext AS secret, p.redmine_user_id AS user
       FROM identity.credentials c JOIN identity.persons p ON p.id = c.person_id`,
    );
    expect(row?.user).toBe(57);
    expect(row?.secret.toString("latin1")).not.toContain(ANA_KEY);
    expect(syncRequests).toContain("key");
    const audit = await one<{ payload: unknown }>(
      "SELECT payload FROM shared.audit_log WHERE action = 'identity.save_tracker_key'",
    );
    expect(JSON.stringify(audit)).not.toContain(ANA_KEY);
  });
});

describe("candidatos, clientes y proyectos", () => {
  it("solo managers", async () => {
    for (const path of ["/v1/clients", "/v1/projects", "/v1/redmine/candidates"]) {
      expect((await call(path, "ana")).status).toBe(403);
    }
  });

  it("la sincronización trae los proyectos que ve la clave; solo los que tienen horas recientes están por decidir (D148)", async () => {
    await withAnaKey();
    const result = await syncCandidates();
    expect(result.ok && result.value.candidates).toBe(3);
    expect(state.requests.filter((r) => r.includes("v[user_id][]=me"))[0]).toContain(
      "v[spent_on][]=2026-10-13&v[spent_on][]=2026-12-11",
    );
    const body = await json<{ lastSyncAt: string; items: Candidate[] }>(
      await call("/v1/redmine/candidates", "manager"),
    );
    expect(body.lastSyncAt).toBe(now.toISOString());
    expect(body.items.map((c) => [c.redmineProjectId, c.lastHoursOn, c.recentHours])).toEqual([
      [418, "2026-12-02", true],
      [433, null, false],
      [412, "2026-12-09", true],
    ]);
    expect(await catalogCounter()).toBe(2);
    // Una pasada sin esas horas no atrasa el último día conocido.
    await sync();
    const again = await json<Items<Candidate>>(await call("/v1/redmine/candidates", "manager"));
    expect(again.items.find((c) => c.redmineProjectId === 418)?.lastHoursOn).toBe("2026-12-02");
  });

  it("clientes: el interno viene de seed, nombre duplicado → 409, el interno no se archiva", async () => {
    const list = await json<Items<ClientView>>(await call("/v1/clients", "manager"));
    expect(list.items).toEqual([
      { id: INTERNAL, name: "Hiberus Industria 5.0", internal: true, archived: false, projects: 0 },
    ]);
    expect((await send("/v1/clients", "manager", "POST", { name: "VW" })).status).toBe(201);
    expect((await send("/v1/clients", "manager", "POST", { name: " vw " })).status).toBe(409);
    expect((await send("/v1/clients", "manager", "POST", { name: "  " })).status).toBe(400);
    expect(
      (await send(`/v1/clients/${INTERNAL}`, "manager", "PATCH", { archived: true })).status,
    ).toBe(422);
  });

  it("un candidato deja de estar por decidir al darle cliente o al descartarlo", async () => {
    await withAnaKey();
    await syncCandidates();
    expect(await catalogCounter()).toBe(2);
    await createClient("VW");
    const clients = await json<Items<ClientView>>(await call("/v1/clients", "manager"));
    const vw = clients.items.find((c) => c.name === "VW");
    syncRequests.length = 0;
    const created = await send("/v1/projects", "manager", "POST", {
      redmineProjectId: 412,
      clientId: vw?.id,
    });
    expect(created.status).toBe(201);
    expect(syncRequests).toEqual(["sync"]);
    expect(await json(created)).toMatchObject({ name: "VW · Picking", redmineProjectId: 412 });
    expect(
      (await send("/v1/projects", "manager", "POST", { redmineProjectId: 412, clientId: vw?.id }))
        .status,
    ).toBe(409);
    expect(
      (await send("/v1/projects", "manager", "POST", { redmineProjectId: 433, clientId: INTERNAL }))
        .status,
    ).toBe(201);
    expect(await catalogCounter()).toBe(1);
    const dismissed = await send("/v1/redmine/candidates/418", "manager", "PATCH", {
      dismissed: true,
    });
    expect(await json(dismissed)).toMatchObject({ redmineProjectId: 418, dismissed: true });
    expect(await catalogCounter()).toBe(0);
    const candidates = await json<Items<Candidate>>(
      await call("/v1/redmine/candidates", "manager"),
    );
    expect(candidates.items).toEqual([expect.objectContaining({ redmineProjectId: 418 })]);
  });

  it("no se archiva un cliente con proyectos; un cliente archivado no recibe proyectos", async () => {
    await withProjects();
    const clients = await json<Items<ClientView>>(await call("/v1/clients", "manager"));
    const vw = clients.items.find((c) => c.name === "VW");
    expect(vw?.projects).toBe(1);
    expect(
      (await send(`/v1/clients/${vw?.id}`, "manager", "PATCH", { archived: true })).status,
    ).toBe(409);
    const other = await json<ClientView>(
      await send("/v1/clients", "manager", "POST", { name: "Archivado" }),
    );
    await send(`/v1/clients/${other.id}`, "manager", "PATCH", { archived: true });
    const projects = await json<Items<ProjectView>>(await call("/v1/projects", "manager"));
    const p433 = projects.items.find((p) => p.redmineProjectId === 433);
    expect(
      (await send(`/v1/projects/${p433?.id}`, "manager", "PATCH", { clientId: other.id })).status,
    ).toBe(422);
    const renamed = await send(`/v1/clients/${other.id}`, "manager", "PATCH", {
      name: "Recuperado",
      archived: false,
    });
    expect(await json(renamed)).toMatchObject({ name: "Recuperado", archived: false });
  });
});

describe("catalog.syncRedmine (D52, D119, D146)", () => {
  const codes = async () =>
    one<{ ext: string; project: number; status: string; deleted: boolean; hours: string | null }>(
      `SELECT r.external_id AS ext, pr.external_id::int AS project, cc.status,
              cc.deleted_at IS NOT NULL AS deleted, cc.estimated_hours::text AS hours
       FROM catalog.charge_codes cc
       JOIN catalog.external_refs r ON r.entity_id = cc.id AND r.kind = 'issue'
       JOIN catalog.external_refs pr ON pr.entity_id = cc.project_id AND pr.kind = 'project'
       ORDER BY r.external_id`,
    );
  const workItemErrors = async () =>
    one<{ number: number; error: string | null }>(
      "SELECT number, charge_code_error AS error FROM catalog.work_items ORDER BY number",
    );

  it("lee miembros, tareas abiertas y cerradas con sus horas estimadas y las horas del proyecto", async () => {
    // Una cuarta tarea que luego se irá a un proyecto fuera del catálogo.
    const result = await withSyncedIssues();
    expect(result.value).toMatchObject({ projects: 2, unreadableProjects: 0, invalidKeys: 0 });
    expect(await codes()).toEqual([
      { ext: "4521", project: 412, status: "open", deleted: false, hours: "120.00" },
      { ext: "4522", project: 412, status: "closed", deleted: false, hours: null },
      { ext: "4523", project: 412, status: "closed", deleted: false, hours: "40.50" },
      { ext: "4524", project: 412, status: "open", deleted: false, hours: "120.00" },
    ]);
    const members = await one<{ u: string; person: string | null }>(
      "SELECT external_user AS u, person_id AS person FROM catalog.project_members ORDER BY 1",
    );
    expect(members.map((m) => m.u)).toEqual(["57", "61"]);
    expect(members[0]?.person).not.toBeNull();
    const entries = await one<{ id: string; day: string; hours: string; person: boolean }>(
      `SELECT external_id AS id, day::text, hours::text, person_id IS NOT NULL AS person
       FROM catalog.project_time_entries ORDER BY 1`,
    );
    expect(entries).toEqual([
      { id: "88001", day: "2026-12-09", hours: "7.50", person: true },
      { id: "88002", day: "2026-11-03", hours: "0.25", person: false },
      { id: "88003", day: "2026-12-01", hours: "2.00", person: false },
    ]);
    // Se leen las horas del mes actual y el anterior (D146).
    expect(
      state.requests.some((r) => r.includes("v[spent_on][]=2026-11-01&v[spent_on][]=2026-12-11")),
    ).toBe(true);
  });

  it("repetirla no cambia nada ni recalcula", async () => {
    const first = await withSyncedIssues();
    expect(first.value.chargeCodesWritten).toBeGreaterThan(0);
    const before = changedCodes.length;
    const result = await sync();
    expect(result.ok && result.value.chargeCodesWritten).toBe(0);
    expect(changedCodes.length).toBe(before);
  });

  it("una lectura a medias falla y no borra nada", async () => {
    await withSyncedIssues();
    state.issues.delete(4522);
    state.failures.set("/issues.json", { status: 500, times: 1 });
    const result = await sync();
    expect(result.ok).toBe(false);
    expect((await codes()).find((c) => c.ext === "4522")?.deleted).toBe(false);
    const [run] = await one<{ error: string }>(
      "SELECT error FROM shared.sweep_runs WHERE job = 'catalog.syncRedmine'",
    );
    expect(run?.error).toContain("HTTP 500");
  });

  it("cerrada, borrada, movida y fuera del catálogo; miembro y horas que desaparecen", async () => {
    await withSyncedIssues();
    // Work items de prueba (P2.3c los sincronizará desde GitHub).
    await pool.query(
      `INSERT INTO catalog.repositories (id, canonical) VALUES ('01938000-0000-7000-8000-0000000000a1', 'github.com/hiberus/picking');
       INSERT INTO catalog.work_items (id, repository_id, number, title, state, charge_code_id, updated_at)
       SELECT gen_random_uuid(), '01938000-0000-7000-8000-0000000000a1', r.external_id::int - 4500, 'issue', 'open', r.entity_id, now()
       FROM catalog.external_refs r WHERE r.kind = 'issue';
       UPDATE catalog.work_items SET charge_code_error = 'conflict' WHERE number = 24;`,
    );
    const ui = state.issues.get(4521);
    if (!ui) throw new Error("falta 4521");
    ui.status = { id: 5, name: "Cerrada", is_closed: true };
    // 4522 ya no está; 4523 pasa al proyecto 433 (del catálogo); 4524 a uno de fuera.
    state.issues.delete(4522);
    const moved = state.issues.get(4523);
    if (moved) {
      moved.project = { id: 433 };
      moved.status = { id: 2, name: "En curso", is_closed: false };
    }
    const outside = state.issues.get(4524);
    if (outside) outside.project = { id: 999 };
    state.memberships.set(
      412,
      (state.memberships.get(412) ?? []).filter((m) => m.user?.id !== 61),
    );
    state.entries = state.entries.filter((e) => e.id !== 88002);

    const result = await sync();
    if (!result.ok) throw new Error(result.error.reason);
    expect(result.value).toMatchObject({ chargeCodesDeleted: 2 });
    expect(await codes()).toEqual([
      { ext: "4521", project: 412, status: "closed", deleted: false, hours: "120.00" },
      { ext: "4522", project: 412, status: "closed", deleted: true, hours: null },
      { ext: "4523", project: 433, status: "open", deleted: false, hours: "40.50" },
      { ext: "4524", project: 412, status: "open", deleted: true, hours: "120.00" },
    ]);
    expect(await workItemErrors()).toEqual([
      { number: 21, error: "closed" },
      { number: 22, error: "not_found" },
      { number: 23, error: null },
      // `conflict` viene del campo de GitHub (P2.3c): la sincronización de Redmine no lo pisa.
      { number: 24, error: "conflict" },
    ]);
    expect(new Set(changedCodes.at(-1)).size).toBe(4);
    const members = await one<{ u: string }>(
      "SELECT external_user AS u FROM catalog.project_members ORDER BY 1",
    );
    expect(members.map((m) => m.u)).toEqual(["57"]);
    const deleted = await one<{ id: string }>(
      "SELECT external_id AS id FROM catalog.project_time_entries WHERE deleted_at IS NOT NULL",
    );
    expect(deleted).toEqual([{ id: "88002" }]);
  });

  it("un proyecto archivado no se lee", async () => {
    await withProjects();
    const projects = await json<Items<ProjectView>>(await call("/v1/projects", "manager"));
    const p433 = projects.items.find((p) => p.redmineProjectId === 433);
    await send(`/v1/projects/${p433?.id}`, "manager", "PATCH", { archived: true });
    state.requests.length = 0;
    await sync();
    expect(state.requests.some((r) => r.startsWith("/projects/412/"))).toBe(true);
    expect(state.requests.some((r) => r.startsWith("/projects/433/"))).toBe(false);
  });

  it("los que agrupan subproyectos y los cerrados no son candidatos; uno del catálogo cerrado se marca (D149)", async () => {
    await withProjects();
    const visible = state.projects.get(ANA_KEY) ?? [];
    const p412 = visible.find((p) => p.id === 412);
    if (p412) p412.status = 5;
    visible.push(
      { id: 500, name: "Bolsas", identifier: "bolsas", status: 1 },
      {
        id: 501,
        name: "Bolsa cliente",
        identifier: "bolsa-cliente",
        status: 1,
        parent: { id: 500 },
      },
      { id: 502, name: "Antiguo", identifier: "antiguo", status: 5 },
    );
    state.entries.push(
      { id: 99010, project: { id: 500 }, user: { id: 57 }, hours: 1, spent_on: "2026-12-10" },
      { id: 99011, project: { id: 502 }, user: { id: 57 }, hours: 1, spent_on: "2026-12-10" },
    );
    await sync();
    const ids = (
      await json<Items<Candidate>>(await call("/v1/redmine/candidates", "manager"))
    ).items.map((c) => c.redmineProjectId);
    expect(ids).toContain(501);
    expect(ids).not.toContain(500);
    expect(ids).not.toContain(502);
    const projects = await json<Items<ProjectView>>(await call("/v1/projects", "manager"));
    expect(projects.items.map((p) => [p.redmineProjectId, p.redmineClosed]).sort()).toEqual([
      [412, true],
      [433, false],
    ]);
  });

  it("401: la clave queda inválida, no se vuelve a usar y no se borra nada", async () => {
    await withProjects();
    // Queda un candidato: 418, descartado.
    await send("/v1/redmine/candidates/418", "manager", "PATCH", { dismissed: true });
    now = new Date("2026-12-11T11:00:00Z");
    state.users.clear();
    const result = await sync();
    // Ninguna clave lee los proyectos: no se toca nada (D52: «horas no disponibles»).
    expect(result.ok && result.value).toMatchObject({ invalidKeys: 1, unreadableProjects: 2 });
    const key = await json<{ invalid: boolean }>(await call("/v1/me/credentials/redmine", "ana"));
    expect(key.invalid).toBe(true);
    // Una clave inválida no cuenta como «Conecta Redmine» hecho.
    const me = await json<{ onboarding: { steps: { redmine: boolean } } }>(
      await call("/v1/me", "ana"),
    );
    expect(me.onboarding.steps.redmine).toBe(false);
    // Sin claves que lean, los candidatos y los miembros siguen como estaban.
    expect(
      (await json<Items<Candidate>>(await call("/v1/redmine/candidates", "manager"))).items,
    ).toHaveLength(1);
    state.requests.length = 0;
    await sync();
    expect(state.requests).toEqual([]);
  });

  it("«Sincronizar» encola la pasada (202)", async () => {
    const res = await call("/v1/catalog/redmine-sync", "manager", { method: "POST" });
    expect(res.status).toBe(202);
    expect(syncRequests.at(-1)).toBe("sync");
  });
});
