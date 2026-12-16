// Aceptación de P2.4d (D105, D170–D172): GET /v1/admin/health y POST /v1/admin/resync-requests.
import { createHash } from "node:crypto";
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JWK,
  type JWTPayload,
  SignJWT,
} from "jose";
import { PgBoss } from "pg-boss";
import { beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { keycloakIdentityProvider } from "../../src/integrations/keycloak/jwt-identity-provider.ts";
import { buildApp } from "../../src/main/app.ts";
import { harnesses, SWEEP_RULES } from "../../src/main/health.ts";
import { createIdentityModule } from "../../src/modules/identity/index.ts";
import { createReportingModule } from "../../src/modules/reporting/index.ts";
import { createUsageModule } from "../../src/modules/usage/index.ts";
import { postgresAuditRecorder } from "../../src/shared/audit/postgres.ts";
import { createDatabase } from "../../src/shared/db/client.ts";
import { fixedClock, workCalendar } from "../../src/shared/kernel/index.ts";
import { createLogger } from "../../src/shared/logging/logger.ts";
import { testCatalogModule } from "../support/catalog.ts";
import { emptyDistributionModule } from "../support/fake-release.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";
import { testPricingModule } from "../support/pricing.ts";
import { testTimesheetsModule } from "../support/timesheets.ts";

const ISSUER = "https://keycloak.test/realms/hiberus";
const AUDIENCE = "forge-api";
// Jueves 10 de diciembre de 2026, 10:00 en Madrid.
const NOW = new Date("2026-12-10T09:00:00Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

let keys: { jwk: JWK; sign: (claims: JWTPayload) => Promise<string> };

beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256" };
  keys = {
    jwk,
    sign: (claims) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: "RS256", kid: "test" })
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey),
  };
});

/**
 * Base propia del test: Salud cuenta problemas de todo el equipo (dispositivos, trabajos, barridos),
 * así que cada test es dueño de todo lo que alimenta el contador.
 */
const freshEnv = async () => {
  const testDb: TestDb = await startTestDb();
  const pool = testDb.pool;
  const db = createDatabase(pool);
  const clock = fixedClock(NOW);
  const calendar = workCalendar([]);
  const audit = postgresAuditRecorder(db, clock);
  const identity = createIdentityModule({
    db,
    audit,
    clock,
    calendar,
    minCliVersion: "0.3.0",
    harnesses,
    serverProblems: () => reporting.health.serverProblems(),
    identityProvider: keycloakIdentityProvider({
      issuer: ISSUER,
      audience: AUDIENCE,
      keys: createLocalJWKSet({ keys: [keys.jwk] }),
    }),
  });
  const reporting = createReportingModule({
    db,
    calendar,
    clock,
    personExists: identity.personExists,
    pendingDays: async () => ({ unconfirmed: [], rejected: [] }),
    team: () => identity.team.report(),
    sweepRules: SWEEP_RULES,
  });
  const app = buildApp({
    logger: createLogger("forge-api", "silent"),
    cliConfig: { issuer: ISSUER, clientId: "forge-cli" },
    webConfig: { issuer: ISSUER, clientId: "forge-web" },
    spa: null,
    identity,
    usage: createUsageModule({ db, devices: identity.devices, audit, clock }),
    pricing: testPricingModule({ db, audit }),
    reporting,
    catalog: testCatalogModule({ db, audit }),
    timesheets: testTimesheetsModule({ db, audit }).timesheets,
    distribution: emptyDistributionModule(),
  });
  const boss = new PgBoss({ connectionString: testDb.url, schema: "pgboss" });
  await boss.start();
  onTestFinished(async () => {
    await boss.stop({ graceful: false });
    await stopTestDb(testDb);
  });
  return { pool, app, boss };
};

let env: Awaited<ReturnType<typeof freshEnv>>;
beforeEach(async () => {
  env = await freshEnv();
});

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const as = (sub: string, manager = false) =>
  keys.sign({
    sub,
    email: `${sub}@hiberus.com`,
    name: sub,
    resource_access: {
      [AUDIENCE]: { roles: manager ? ["forge-user", "forge-manager"] : ["forge-user"] },
    },
  });
const call = (token: string, method: string, path: string, body?: unknown) =>
  env.app.request(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const register = async (token: string, machine: string) => {
  const res = await call(token, "POST", "/v1/devices", {
    deviceId: null,
    label: machine,
    os: "linux",
    arch: "amd64",
    machineHash: sha(machine),
  });
  return ((await res.json()) as { id: string }).id;
};
type Collector = {
  toolKind: string;
  harnessVersion: string;
  state: "ok" | "untested" | "paused";
  since?: string;
};
const heartbeat = (
  token: string,
  deviceId: string,
  collectors: Collector[],
  extra: { cliVersion?: string; resyncDone?: string[] } = {},
) =>
  call(token, "POST", "/v1/devices/heartbeat", {
    deviceId,
    cliVersion: extra.cliVersion ?? "0.3.0",
    collectors: collectors.map((c) => ({
      toolKind: c.toolKind,
      detected: true,
      harnessVersion: c.harnessVersion,
      testedRange: null,
      state: c.state,
      reason: c.state === "paused" ? "format_unrecognized" : null,
      since: c.since ?? null,
      malformed: {},
      lastEventAt: null,
    })),
    discardedChannels: [],
    doctor: null,
    resyncDone: extra.resyncDone ?? [],
  });

type Health = {
  counter: number;
  versions: {
    toolKind: string;
    harnessVersion: string | null;
    state: string;
    devices: number;
    paused: { deviceLabel: string; daysLeft: number | null }[];
  }[];
  resyncs: { id: string; done: number; total: number; missing: { state: string }[] }[];
  rereadableTools: string[];
  devices: { label: string; problems: { kind: string }[] }[];
  server: {
    sweeps: { job: string; late: boolean }[];
    failedJobs: { queue: string; error: string | null }[];
    valuation: { byReason: Record<string, number>; undecidedModels: number; unknown: number };
  };
};
const health = async (token: string) => {
  const res = await call(token, "GET", "/v1/admin/health");
  expect(res.status).toBe(200);
  return (await res.json()) as Health;
};
const menuHealth = async (token: string) =>
  ((await (await call(token, "GET", "/v1/me")).json()) as { counters: { health?: number } })
    .counters.health;

describe("Salud (D105)", () => {
  it("sin rol de manager → 403", async () => {
    const token = await as("kc-ana");
    expect((await call(token, "GET", "/v1/admin/health")).status).toBe(403);
    const res = await call(token, "POST", "/v1/admin/resync-requests", {
      toolKind: "opencode",
      since: "2026-12-01",
      minCliVersion: "0.3.0",
      reason: "parser",
    });
    expect(res.status).toBe(403);
  });

  it("dispositivos, versiones, trabajos fallidos y barridos aparecen y suman lo que deben", async () => {
    const marta = await as("kc-marta", true);
    const javier = await as("kc-javier");
    // Un dispositivo sin heartbeat desde el lunes 7 por la mañana: martes y miércoles enteros.
    const offline = await register(javier, "javier-portatil");
    await heartbeat(javier, offline, [
      { toolKind: "opencode", harnessVersion: "2.4.3", state: "ok" },
    ]);
    await env.pool.query("UPDATE identity.device_status SET at = $1 WHERE device_id = $2", [
      new Date("2026-12-07T08:00:00Z"),
      offline,
    ]);
    // Otra persona con Claude Code en pausa desde hace 4 días y una versión no probada.
    const lucia = await as("kc-lucia");
    const paused = await register(lucia, "lucia-mac");
    await heartbeat(lucia, paused, [
      {
        toolKind: "claude_code",
        harnessVersion: "2.2.0",
        state: "paused",
        since: minutesAgo(4 * 24 * 60).toISOString(),
      },
      { toolKind: "copilot_cli", harnessVersion: "1.0.9", state: "untested" },
    ]);

    // Un trabajo fallido (último intento) y otro que falló pero luego fue bien.
    await env.boss.createQueue("pricing.snapshot", { retryLimit: 0 });
    const failed = await env.boss.send("pricing.snapshot", {});
    const [job] = await env.boss.fetch("pricing.snapshot");
    if (!failed || !job) throw new Error("sin trabajo");
    await env.boss.fail("pricing.snapshot", job.id, new Error("models.dev: unavailable: 503"));
    await env.pool.query("UPDATE pgboss.job SET completed_on = $1 WHERE id = $2", [
      minutesAgo(30),
      job.id,
    ]);

    // Valoración terminó bien hace 20 min (atrasada); imputación hace 2; precios hace 1 h.
    await env.pool.query(
      `INSERT INTO shared.sweep_runs (job, last_started_at, last_finished_at, last_succeeded_at, processed)
       VALUES ('valuation.value', $1, $1, $1, 3), ('attribution.resolve', $2, $2, $2, 0),
              ('pricing.snapshot', $3, $3, $3, 0)`,
      [minutesAgo(20), minutesAgo(2), minutesAgo(60)],
    );
    // Un uso de un modelo sin decidir: pendiente con su motivo, sin sumar.
    const ingested = await call(lucia, "POST", "/v1/ingest/events", {
      events: [
        {
          schema: "forge.usage.v1",
          eventId: `sha256:${sha("health-event")}`,
          occurredAt: "2026-12-09T10:00:00Z",
          deviceId: paused,
          tool: { kind: "copilot_cli", version: "1.0.9" },
          parserRev: 1,
          session: { externalId: "ses-health" },
          provider: { raw: "github-copilot" },
          model: { raw: "modelo-nuevo" },
          tokens: {
            input: 1,
            output: 1,
            cacheRead: 0,
            cacheWrite5m: 0,
            cacheWrite1h: 0,
            reasoning: 0,
          },
          speed: "standard",
          reported: { costUsd: null, credits: 1 },
          context: { repo: null, branch: null, path: null, pathKind: null },
          durationMs: null,
          estimated: false,
        },
      ],
    });
    expect(((await ingested.json()) as { accepted: number }).accepted).toBe(1);
    await env.pool.query(
      `INSERT INTO valuation.pending_valuations (usage_event_id, reason, model_alias_id, since, last_tried_at)
       SELECT id, 'model_pending', gen_random_uuid(), $1, $1 FROM usage.usage_events`,
      [minutesAgo(120)],
    );

    const h = await health(marta);
    expect(h.devices).toEqual([
      expect.objectContaining({
        label: "javier-portatil",
        problems: [expect.objectContaining({ kind: "offline" })],
      }),
    ]);
    const claude = h.versions.find((v) => v.toolKind === "claude_code");
    expect(claude).toMatchObject({ harnessVersion: "2.2.0", state: "paused", devices: 1 });
    expect(claude?.paused).toEqual([
      expect.objectContaining({ deviceLabel: "lucia-mac", daysLeft: 26 }),
    ]);
    expect(h.versions.find((v) => v.toolKind === "copilot_cli")?.state).toBe("untested");
    expect(h.versions.find((v) => v.toolKind === "opencode")?.state).toBe("ok");
    // Las versiones en pausa, primero.
    expect(h.versions[0]?.state).toBe("paused");
    expect(h.server.failedJobs).toEqual([
      {
        queue: "pricing.snapshot",
        failedAt: expect.any(String),
        error: "models.dev: unavailable: 503",
      },
    ]);
    expect(h.server.sweeps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ job: "valuation.value", late: true }),
        expect.objectContaining({ job: "attribution.resolve", late: false }),
        expect.objectContaining({ job: "pricing.snapshot", late: false }),
      ]),
    );
    expect(h.server.valuation).toEqual({
      byReason: { model_pending: 1 },
      undecidedModels: 1,
      unknown: 0,
    });
    expect(h.rereadableTools).toEqual(["claude_code", "copilot_cli", "opencode"]);
    // Sin conexión + en pausa + trabajo fallido + valoración atrasada; la versión no probada y el
    // modelo sin decidir no suman.
    expect(h.counter).toBe(4);
    expect(await menuHealth(marta)).toBe(4);

    // Un intento posterior que termina bien ya no deja el trabajo como fallido.
    await env.boss.send("pricing.snapshot", {});
    const [retry] = await env.boss.fetch("pricing.snapshot");
    if (!retry) throw new Error("sin trabajo");
    await env.boss.complete("pricing.snapshot", retry.id);
    expect((await health(marta)).server.failedJobs).toEqual([]);
  });

  it("otro dispositivo de la persona conectado: el que no se conecta no es un problema (D172)", async () => {
    const javier = await as("kc-javier");
    const marta = await as("kc-marta", true);
    // El portátil de javier lleva sin heartbeat desde el lunes 7: solo, es un problema.
    const offline = await register(javier, "javier-portatil");
    await heartbeat(javier, offline, [
      { toolKind: "opencode", harnessVersion: "2.4.3", state: "ok" },
    ]);
    await env.pool.query("UPDATE identity.device_status SET at = $1 WHERE device_id = $2", [
      new Date("2026-12-07T08:00:00Z"),
      offline,
    ]);
    expect((await health(marta)).devices.map((d) => d.label)).toContain("javier-portatil");
    const wsl = await register(javier, "javier-wsl");
    await heartbeat(javier, wsl, [{ toolKind: "opencode", harnessVersion: "2.4.3", state: "ok" }]);
    // Ahora javier tiene un dispositivo conectado: el portátil queda cubierto.
    expect((await health(marta)).devices.map((d) => d.label)).not.toContain("javier-portatil");
  });
});

describe("Relecturas (D104, D170)", () => {
  it("una relectura de opencode llega solo a los dispositivos con opencode y queda hecha al confirmarla", async () => {
    const marta = await as("kc-marta", true);
    const pablo = await as("kc-pablo");
    const withOpencode = await register(pablo, "pablo-oc");
    await heartbeat(pablo, withOpencode, [
      { toolKind: "opencode", harnessVersion: "2.4.3", state: "ok" },
    ]);
    const claudeOnly = await register(pablo, "pablo-claude");
    await heartbeat(pablo, claudeOnly, [
      { toolKind: "claude_code", harnessVersion: "2.1.341", state: "ok" },
    ]);
    const oldCli = await register(pablo, "pablo-viejo");
    await heartbeat(
      pablo,
      oldCli,
      [{ toolKind: "opencode", harnessVersion: "2.4.3", state: "ok" }],
      { cliVersion: "0.2.0" },
    );

    const res = await call(marta, "POST", "/v1/admin/resync-requests", {
      toolKind: "opencode",
      toolVersion: "2.4.3",
      since: "2026-12-01",
      minCliVersion: "0.3.0",
      reason: "Arreglo del parser de compactación",
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { id: string; done: number; total: number };
    // Los dos de pablo con opencode (el de CLI viejo cuenta como pendiente).
    expect(created).toMatchObject({ done: 0 });

    // Solo los dispositivos con opencode la reciben.
    const reply = async (id: string, collectors: Collector[], done: string[] = []) =>
      (await (await heartbeat(pablo, id, collectors, { resyncDone: done })).json()) as {
        resyncRequests: { id: string; toolKind: string }[];
      };
    const oc = [{ toolKind: "opencode", harnessVersion: "2.4.3", state: "ok" as const }];
    expect((await reply(withOpencode, oc)).resyncRequests.map((r) => r.id)).toEqual([created.id]);
    expect(
      (
        await reply(claudeOnly, [
          { toolKind: "claude_code", harnessVersion: "2.1.341", state: "ok" },
        ])
      ).resyncRequests,
    ).toEqual([]);

    // El siguiente heartbeat la confirma.
    expect((await reply(withOpencode, oc, [created.id])).resyncRequests).toEqual([]);
    const progress = (await health(marta)).resyncs.find((r) => r.id === created.id);
    expect(progress?.done).toBe(1);
    expect(progress?.total).toBe(created.total);
    expect(progress?.missing.map((m) => m.state)).toContain("old_cli");
  });

  it("422 sin dispositivos con esa herramienta o si no se puede releer", async () => {
    const marta = await as("kc-marta", true);
    const body = { since: "2026-12-01", minCliVersion: "0.3.0", reason: "x" };
    expect(
      (
        await call(marta, "POST", "/v1/admin/resync-requests", {
          ...body,
          toolKind: "opencode",
          toolVersion: "9.9.9",
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await call(marta, "POST", "/v1/admin/resync-requests", {
          ...body,
          toolKind: "copilot_vscode",
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await call(marta, "POST", "/v1/admin/resync-requests", {
          ...body,
          toolKind: "opencode",
          minCliVersion: "1",
        })
      ).status,
    ).toBe(400);
  });
});
