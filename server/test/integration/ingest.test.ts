// Aceptación de P1.3a: registro de dispositivos, heartbeat e ingesta idempotente (D56, D114, D123).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keycloakIdentityProvider } from "../../src/integrations/keycloak/jwt-identity-provider.ts";
import { buildApp } from "../../src/main/app.ts";
import { createIdentityModule } from "../../src/modules/identity/index.ts";
import { createReportingModule } from "../../src/modules/reporting/index.ts";
import { createUsageModule, type UsageModule } from "../../src/modules/usage/index.ts";
import { postgresAuditRecorder } from "../../src/shared/audit/postgres.ts";
import { usageEventV1Schema } from "../../src/shared/contracts/usage-event.v1.gen.ts";
import { createDatabase } from "../../src/shared/db/client.ts";
import { systemClock, workCalendar } from "../../src/shared/kernel/index.ts";
import { createLogger } from "../../src/shared/logging/logger.ts";
import { testCatalogModule } from "../support/catalog.ts";
import { emptyDistributionModule } from "../support/fake-release.ts";
import { testPricingModule } from "../support/pricing.ts";
import { testTimesheetsModule } from "../support/timesheets.ts";
import { startPostgres } from "./postgres.ts";

const ISSUER = "https://keycloak.test/realms/hiberus";
const AUDIENCE = "forge-api";

let container: StartedPostgreSqlContainer;
let pool: pg.Pool;
let app: ReturnType<typeof buildApp>;
let usage: UsageModule;
let tokens: Record<"ana" | "luis", string>;
/** Avisos de la ingesta a los barridos (despiertan la valoración, D102). */
let wakes = 0;

beforeAll(async () => {
  ({ container, pool } = await startPostgres());
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256" };
  const sign = (sub: string) =>
    new SignJWT({
      sub,
      email: `${sub}@hiberus.com`,
      name: sub,
      resource_access: { [AUDIENCE]: { roles: ["forge-user"] } },
    })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setExpirationTime("10m")
      .sign(privateKey);
  tokens = { ana: await sign("ana"), luis: await sign("luis") };
  const db = createDatabase(pool);
  const audit = postgresAuditRecorder(db, systemClock);
  const identity = createIdentityModule({
    db,
    calendar: workCalendar([]),
    audit,
    clock: systemClock,
    minCliVersion: "0.3.0",
    identityProvider: keycloakIdentityProvider({
      issuer: ISSUER,
      audience: AUDIENCE,
      keys: createLocalJWKSet({ keys: [jwk] }),
    }),
  });
  usage = createUsageModule({
    db,
    devices: identity.devices,
    audit,
    clock: systemClock,
    changed: () => {
      wakes += 1;
    },
  });
  app = buildApp({
    logger: createLogger("forge-api", "silent"),
    cliConfig: { issuer: ISSUER, clientId: "forge-cli" },
    webConfig: { issuer: ISSUER, clientId: "forge-web" },
    spa: null,
    identity,
    usage,
    pricing: testPricingModule({ db, audit }),
    reporting: createReportingModule({
      db,
      calendar: workCalendar([]),
      clock: systemClock,
      personExists: identity.personExists,
      pendingDays: async () => ({ unconfirmed: [], rejected: [] }),
    }),
    catalog: testCatalogModule({ db, audit }),
    timesheets: testTimesheetsModule({ db, audit }).timesheets,
    distribution: emptyDistributionModule(),
  });
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await container?.stop();
});

type Who = keyof typeof tokens;
const call = (who: Who, method: string, path: string, body?: unknown, headers = {}) =>
  app.request(path, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who]}`,
      "Content-Type": "application/json",
      ...headers,
    },
    ...(body === undefined
      ? {}
      : { body: body instanceof Uint8Array ? body : JSON.stringify(body) }),
  });
const json = async <T = Record<string, unknown>>(res: Response): Promise<T> =>
  (await res.json()) as T;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const register = async (who: Who, machine: string, deviceId: string | null = null) => {
  const res = await call(who, "POST", "/v1/devices", {
    deviceId,
    label: `${who}-${machine}`,
    os: "linux",
    arch: "amd64",
    machineHash: sha(machine),
  });
  return { status: res.status, id: (await json<{ id: string }>(res)).id };
};

let seq = 0;
const event = (deviceId: string, over: Record<string, unknown> = {}) => ({
  schema: "forge.usage.v1",
  eventId: `sha256:${sha(`event-${++seq}`)}`,
  occurredAt: "2026-11-30T23:30:00Z", // diciembre en Madrid
  deviceId,
  tool: { kind: "claude_code", version: "2.1.340" },
  parserRev: 1,
  session: { externalId: "ses-1" },
  provider: { raw: "anthropic" },
  model: { raw: "claude-sonnet-5-5" },
  tokens: { input: 10, output: 20, cacheRead: 30, cacheWrite5m: 0, cacheWrite1h: 40, reasoning: 0 },
  speed: "standard",
  reported: { costUsd: null, credits: null },
  context: { repo: "github.com/x/y", branch: "56-boton", path: "~/dev/y", pathKind: "posix" },
  durationMs: 1000,
  estimated: false,
  ...over,
});

type IngestBody = {
  accepted: number;
  duplicated: number;
  superseded: number;
  rejected: { index: number; eventId: string | null; reason: string }[];
};
const ingest = async (who: Who, events: unknown[]) =>
  call(who, "POST", "/v1/ingest/events", { events });

describe("Dispositivos (D123)", () => {
  it("registrar dos veces (mismo deviceId o mismo machine_hash) devuelve el mismo id", async () => {
    const first = await register("ana", "m-1");
    expect(first.status).toBe(201);
    expect(await register("ana", "m-1", first.id)).toEqual({ status: 200, id: first.id });
    expect(await register("ana", "m-1")).toEqual({ status: 200, id: first.id });
    // Otra persona en la misma máquina tiene su propio dispositivo.
    expect((await register("luis", "m-1")).id).not.toBe(first.id);
  });

  it("uno revocado crea otro y deja de aparecer en /me/devices", async () => {
    const { id } = await register("ana", "m-2");
    expect((await call("ana", "DELETE", `/v1/me/devices/${id}`)).status).toBe(204);
    const again = await register("ana", "m-2", id);
    expect(again.status).toBe(201);
    expect(again.id).not.toBe(id);
    const list = await json<{ items: { id: string }[] }>(
      await call("ana", "GET", "/v1/me/devices"),
    );
    expect(list.items.map((d) => d.id)).toContain(again.id);
    expect(list.items.map((d) => d.id)).not.toContain(id);
  });

  it("revocar uno de otra persona → 404", async () => {
    const { id } = await register("luis", "m-3");
    expect((await call("ana", "DELETE", `/v1/me/devices/${id}`)).status).toBe(404);
  });

  it("heartbeat guarda device_status y responde minCliVersion y relecturas", async () => {
    const { id } = await register("ana", "m-4");
    const res = await call("ana", "POST", "/v1/devices/heartbeat", {
      deviceId: id,
      cliVersion: "0.3.1",
      collectors: [
        {
          toolKind: "claude_code",
          detected: true,
          harnessVersion: "2.1.340",
          testedRange: { min: "2.1.300", max: "2.1.340" },
          state: "ok",
          reason: null,
          since: null,
          malformed: { bad_json: 2 },
          lastEventAt: "2026-12-10T09:00:00Z",
        },
      ],
      discardedChannels: [{ toolKind: "opencode", providerRaw: "opencode-go", count: 7 }],
      doctor: { service: "ok" },
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ minCliVersion: "0.3.0", resyncRequests: [] });
    const list = await json<{ items: { id: string; status: { cliVersion: string } | null }[] }>(
      await call("ana", "GET", "/v1/me/devices"),
    );
    expect(list.items.find((d) => d.id === id)?.status?.cliVersion).toBe("0.3.1");
  });

  it("heartbeat de un dispositivo de otra persona o revocado → 403", async () => {
    const luis = await register("luis", "m-5");
    const body = (deviceId: string) => ({
      deviceId,
      cliVersion: "0.3.1",
      collectors: [],
      discardedChannels: [],
      doctor: null,
    });
    expect((await call("ana", "POST", "/v1/devices/heartbeat", body(luis.id))).status).toBe(403);
    await call("luis", "DELETE", `/v1/me/devices/${luis.id}`);
    expect((await call("luis", "POST", "/v1/devices/heartbeat", body(luis.id))).status).toBe(403);
  });
});

describe("Ingesta (D56, D114)", () => {
  let anaDevice: string;
  let luisDevice: string;
  beforeAll(async () => {
    anaDevice = (await register("ana", "ingest-ana")).id;
    luisDevice = (await register("luis", "ingest-luis")).id;
  });

  it("el mismo lote dos veces → duplicated = n", async () => {
    const batch = [event(anaDevice), event(anaDevice), event(anaDevice)];
    const before = wakes;
    const first = await json<IngestBody>(await ingest("ana", batch));
    expect(first).toEqual({ accepted: 3, duplicated: 0, superseded: 0, rejected: [] });
    expect(wakes).toBe(before + 1);
    const second = await json<IngestBody>(await ingest("ana", batch));
    expect(second).toEqual({ accepted: 0, duplicated: 3, superseded: 0, rejected: [] });
    // Un lote repetido no despierta a nadie: no hay nada nuevo que valorar.
    expect(wakes).toBe(before + 1);

    const { rows } = await pool.query(
      "SELECT period, tok_cache_write_1h, person_id IS NOT NULL AS has_person FROM usage.usage_events WHERE event_id = $1",
      [batch[0]?.eventId],
    );
    expect(rows).toEqual([{ period: "2026-12", tok_cache_write_1h: "40", has_person: true }]);
  });

  it.each(["codex-desktop", "opencode-openai"])(
    "guarda %s una sola vez con sus medidas originales",
    async (file) => {
      const path = new URL(`../../../contracts/examples/valid/${file}.json`, import.meta.url);
      const example = usageEventV1Schema.parse(JSON.parse(readFileSync(path, "utf8")));
      const batch = [{ ...example, deviceId: anaDevice }];
      expect(await json<IngestBody>(await ingest("ana", batch))).toMatchObject({
        accepted: 1,
        rejected: [],
      });
      expect(await json<IngestBody>(await ingest("ana", batch))).toMatchObject({
        accepted: 0,
        duplicated: 1,
        rejected: [],
      });
      const { rows } = await pool.query(
        `SELECT e.tool_kind, e.provider_raw, s.external_id, e.tok_input, e.tok_cache_read,
              e.tok_output, e.tok_reasoning, e.reported_cost_usd, e.reported_credits
         FROM usage.usage_events e JOIN usage.sessions s ON s.id = e.session_id
        WHERE e.event_id = $1`,
        [example.eventId],
      );
      expect(rows).toEqual([
        {
          tool_kind: example.tool.kind,
          provider_raw: "openai",
          external_id: example.session.externalId,
          tok_input: String(example.tokens.input),
          tok_cache_read: String(example.tokens.cacheRead),
          tok_output: String(example.tokens.output),
          tok_reasoning: String(example.tokens.reasoning),
          reported_cost_usd: example.reported.costUsd?.toString() ?? null,
          reported_credits: null,
        },
      ]);
    },
  );

  it("parserRev mayor → superseded = n y solo cambian las medidas (auditado)", async () => {
    const original = [event(anaDevice), event(anaDevice)];
    await ingest("ana", original);
    const fixed = original.map((e) => ({
      ...e,
      parserRev: 2,
      tool: { kind: "claude_code", version: "9.9.9" },
      model: { raw: "claude-opus-5-5" },
      tokens: { ...e.tokens, output: 99 },
      reported: { costUsd: 0.000123, credits: null },
      initiator: "agent",
      effort: "high",
      contextLimit: 200000,
    }));
    const before = wakes;
    const res = await json<IngestBody>(await ingest("ana", fixed));
    expect(res).toEqual({ accepted: 0, duplicated: 0, superseded: 2, rejected: [] });
    expect(wakes).toBe(before + 1);

    const { rows } = await pool.query(
      `SELECT model_raw, tok_output, reported_cost_usd, initiator, effort, context_limit,
              parser_rev, tool_version, measures_replaced_at IS NOT NULL AS replaced
         FROM usage.usage_events WHERE event_id = $1`,
      [original[0]?.eventId],
    );
    expect(rows[0]).toEqual({
      model_raw: "claude-opus-5-5",
      tok_output: "99",
      reported_cost_usd: "0.000123",
      initiator: "agent",
      effort: "high",
      context_limit: 200000,
      parser_rev: 2,
      tool_version: "2.1.340",
      replaced: true,
    });
    const audit = await pool.query(
      "SELECT payload FROM shared.audit_log WHERE action = 'usage.replaceMeasures' AND payload->>'eventId' = $1",
      [original[0]?.eventId],
    );
    expect(audit.rows[0]?.payload).toMatchObject({
      parserRev: { before: 1, after: 2 },
      before: { tokens: { output: 20 } },
      after: { tokens: { output: 99 } },
    });
  });

  it("parserRev mayor con otro occurredAt → immutable_changed", async () => {
    const e = event(anaDevice);
    await ingest("ana", [e]);
    const res = await json<IngestBody>(
      await ingest("ana", [{ ...e, parserRev: 2, occurredAt: "2026-11-30T23:31:00Z" }]),
    );
    expect(res.rejected).toEqual([{ index: 0, eventId: e.eventId, reason: "immutable_changed" }]);
  });

  it("eventId existente de otra persona → conflict sin tocar el original", async () => {
    const e = event(anaDevice);
    await ingest("ana", [e]);
    const stolen = { ...e, deviceId: luisDevice, parserRev: 5, tokens: { ...e.tokens, output: 1 } };
    const res = await json<IngestBody>(await ingest("luis", [stolen]));
    expect(res.rejected).toEqual([{ index: 0, eventId: e.eventId, reason: "conflict" }]);
    const { rows } = await pool.query(
      "SELECT tok_output, parser_rev FROM usage.usage_events WHERE event_id = $1",
      [e.eventId],
    );
    expect(rows).toEqual([{ tok_output: "20", parser_rev: 1 }]);
  });

  it("occurredAt a 2 h vista → clock; un evento inválido no rechaza el lote", async () => {
    const future = new Date(Date.now() + 2 * 3600_000).toISOString();
    const res = await json<IngestBody>(
      await ingest("ana", [
        event(anaDevice, { occurredAt: future }),
        { ...event(anaDevice), tokens: { input: -1 } },
        event(anaDevice, { campoNuevo: true }),
      ]),
    );
    expect(res.accepted).toBe(1);
    expect(res.rejected.map((r) => [r.index, r.reason])).toEqual([
      [0, "clock"],
      [1, "invalid"],
    ]);
  });

  it("dispositivo revocado o de otra persona → 403", async () => {
    expect((await ingest("ana", [event(luisDevice)])).status).toBe(403);
    const { id } = await register("ana", "to-revoke");
    await call("ana", "DELETE", `/v1/me/devices/${id}`);
    expect((await ingest("ana", [event(id)])).status).toBe(403);
  });

  it("acepta gzip y agrupa sesiones (subagente con padre)", async () => {
    const events = [
      event(anaDevice, { session: { externalId: "ses-gz", parentExternalId: "ses-root" } }),
      event(anaDevice, {
        session: { externalId: "ses-gz", parentExternalId: "ses-root" },
        occurredAt: "2026-12-01T10:00:00Z",
      }),
    ];
    const res = await call(
      "ana",
      "POST",
      "/v1/ingest/events",
      gzipSync(JSON.stringify({ events })),
      {
        "Content-Encoding": "gzip",
      },
    );
    expect((await json<IngestBody>(res)).accepted).toBe(2);
    const { rows } = await pool.query(
      "SELECT parent_external_id, started_at, last_event_at FROM usage.sessions WHERE external_id = 'ses-gz'",
    );
    expect(rows).toEqual([
      {
        parent_external_id: "ses-root",
        started_at: new Date("2026-11-30T23:30:00Z"),
        last_event_at: new Date("2026-12-01T10:00:00Z"),
      },
    ]);
  });

  it("lote vacío o de más de 500 → 400", async () => {
    expect((await ingest("ana", [])).status).toBe(400);
    const many = Array.from({ length: 501 }, () => ({}));
    expect((await ingest("ana", many)).status).toBe(400);
  });

  it("más de 60 lotes por minuto del dispositivo → 429 con Retry-After", async () => {
    const { id } = await register("ana", "rate-limit");
    const statuses: number[] = [];
    for (let i = 0; i < 61; i++) statuses.push((await ingest("ana", [event(id)])).status);
    expect(statuses.slice(0, 60).every((s) => s === 200)).toBe(true);
    const last = await ingest("ana", [event(id)]);
    expect(last.status).toBe(429);
    expect(Number(last.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("Canales (D58)", () => {
  it("GET /v1/ingest/channels publica los canales que paga Hiberus", async () => {
    const body = await json<{ items: { toolKind: string; provider: string }[] }>(
      await call("ana", "GET", "/v1/ingest/channels"),
    );
    expect(body.items).toContainEqual({ toolKind: "claude_code", provider: "*" });
    expect(body.items).toContainEqual({ toolKind: "opencode", provider: "litellm" });
    expect(body.items).toContainEqual({ toolKind: "opencode", provider: "github-copilot" });
    expect(body.items).toContainEqual({ toolKind: "opencode", provider: "openai" });
    expect(body.items.filter((item) => item.toolKind === "codex")).toEqual([
      { toolKind: "codex", provider: "openai" },
    ]);
    expect(body.items).not.toContainEqual(expect.objectContaining({ provider: "opencode-go" }));
  });

  it("resuelve el canal exacto antes del comodín y deja sin asignar los proveedores ajenos", async () => {
    const code = async (tool: string, provider: string) => {
      const id = await usage.subscriptionFor(tool, provider);
      const { rows } = await pool.query("SELECT code FROM pricing.subscriptions WHERE id = $1", [
        id,
      ]);
      return rows[0]?.code;
    };
    expect(await code("claude_code", "github-copilot")).toBe("copilot");
    expect(await code("claude_code", "anthropic")).toBe("claude_enterprise");
    expect(await code("opencode", "github-copilot")).toBe("copilot");
    expect(await code("opencode", "openai")).toBe("chatgpt");
    expect(await code("codex", "openai")).toBe("chatgpt");
    expect(await usage.subscriptionFor("codex", "vscode-proxy")).toBeNull();
    expect(await usage.subscriptionFor("codex", "external")).toBeNull();
    expect(await usage.subscriptionFor("opencode", "opencode-go")).toBeNull();
  });
});
