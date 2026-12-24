// Aceptación de P1.3a: registro de dispositivos, heartbeat e ingesta idempotente (D56, D114, D123); y de
// P4.6a: lo que no se puede guardar y lo anterior al lanzamiento se rechaza uso a uno (D214).
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPeriodsModule } from "../../src/modules/periods/index.ts";
import type { UsageModule } from "../../src/modules/usage/index.ts";
import { createValuationModule } from "../../src/modules/valuation/index.ts";
import { type Day, startOfDay, systemClock, workCalendar } from "../../src/shared/kernel/index.ts";
import { postgresSweepRecorder } from "../../src/shared/sweeps/postgres.ts";
import { buildTestApp, type TestApp } from "../support/app.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";
import { settledUsageHistory } from "../support/usage.ts";

let testDb: TestDb | undefined;
let pool: pg.Pool;
let forge: TestApp;
let usage: UsageModule;
let tokens: Record<"ana" | "luis", string>;
/** Avisos de la ingesta a los barridos (despiertan la valoración, D102). */
const wakes = () => forge.signals.usageChanges;

beforeAll(async () => {
  testDb = await startTestDb();
  pool = testDb.pool;
  forge = await buildTestApp(testDb, { calendar: workCalendar([]), minCliVersion: "0.3.0" });
  usage = forge.modules.usage;
  tokens = { ana: await forge.tokens.as("ana"), luis: await forge.tokens.as("luis") };
}, 180_000);

afterAll(async () => {
  await stopTestDb(testDb);
});

type Who = keyof typeof tokens;
const call = (who: Who, method: string, path: string, body?: unknown, headers = {}) =>
  forge.app.request(path, {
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

  const tool = (over: Record<string, unknown> = {}) => ({
    toolKind: "claude_code",
    detected: true,
    version: "2.1.340",
    state: "ok",
    reason: null,
    since: null,
    malformed: { bad_json: 2 },
    lastUseAt: "2026-12-10T09:00:00Z",
    ...over,
  });
  const beat = (deviceId: string, tools: unknown) =>
    call("ana", "POST", "/v1/devices/heartbeat", {
      deviceId,
      cliVersion: "0.6.0",
      tools,
      discardedChannels: [{ toolKind: "opencode", providerRaw: "opencode-go", count: 7 }],
      doctor: { checks: [] },
    });
  const statusOf = async (id: string) =>
    (
      await json<{
        items: { id: string; status: { cliVersion: string; tools: unknown[] } | null }[];
      }>(await call("ana", "GET", "/v1/me/devices"))
    ).items.find((d) => d.id === id)?.status;

  it("heartbeat guarda device_status y responde minCliVersion y relecturas", async () => {
    const { id } = await register("ana", "m-4");
    const res = await beat(id, [tool()]);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ minCliVersion: "0.3.0", resyncRequests: [] });
    const status = await statusOf(id);
    expect(status?.cliVersion).toBe("0.6.0");
    expect(status?.tools).toEqual([{ ...tool(), diaryDaysLeft: null }]);
  });

  it("un estado o un motivo desconocido → 400; una combinación rara se guarda (D104)", async () => {
    const { id } = await register("ana", "m-6");
    expect((await beat(id, [tool({ state: "paused" })])).status).toBe(400);
    expect((await beat(id, [tool({ state: "no_telemetry", reason: "otro" })])).status).toBe(400);
    // Un 400 lo dejaría sin `minCliVersion`: solo se miran los valores, no que casen.
    const odd = [
      tool({ reason: "managed", since: "2026-12-01T00:00:00Z" }),
      tool({ toolKind: "codex", state: "missing_calls", reason: "port_closed" }),
      tool({ toolKind: "opencode", state: "no_telemetry" }),
    ];
    const res = await beat(id, odd);
    expect(res.status).toBe(200);
    expect((await statusOf(id))?.tools).toEqual(odd.map((t) => ({ ...t, diaryDaysLeft: null })));
    const manager = await forge.tokens.as("jefa", { manager: true });
    expect((await forge.call(manager, "GET", "/v1/admin/health")).status).toBe(200);
  });

  it("lo que publica la herramienta no se rechaza por su forma: se recorta y se limpia", async () => {
    const { id } = await register("ana", "m-8");
    const emoji = "\u{1F600}";
    const versions: [string, string | null][] = [
      ["", null],
      ["  ", null],
      ["\0", null],
      ["2.1\0.340 ", "2.1.340"],
      ["9".repeat(101), "9".repeat(100)],
      // El corte parte el emoji: medio carácter no cabe en `jsonb`.
      [`${"9".repeat(99)}${emoji}`, "9".repeat(99)],
      [`2.1 ${emoji}`, `2.1 ${emoji}`],
    ];
    const providers: [string, string][] = [
      ["", ""],
      ["otro\0", "otro"],
      ["p".repeat(201), "p".repeat(200)],
    ];
    const res = await call("ana", "POST", "/v1/devices/heartbeat", {
      deviceId: id,
      cliVersion: "0.6.0",
      tools: versions.map(([version]) => tool({ version })),
      discardedChannels: providers.map(([providerRaw]) => ({
        toolKind: "opencode",
        providerRaw,
        count: 1,
      })),
      doctor: null,
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ minCliVersion: "0.3.0", resyncRequests: [] });
    expect(await statusOf(id)).toMatchObject({
      tools: versions.map(([, version]) => ({ version })),
      discardedChannels: providers.map(([, providerRaw]) => ({ providerRaw })),
    });
  });

  it("tools y doctor de más de 64 KB → 413, y se conserva el estado anterior", async () => {
    const { id } = await register("ana", "m-9");
    expect((await beat(id, [tool()])).status).toBe(200);
    const before = await statusOf(id);
    const malformed = Object.fromEntries(
      Array.from({ length: 1000 }, (_, i) => [`${i}`.padStart(80, "x"), 1]),
    );
    const res = await beat(id, [tool({ version: "9.9.9", malformed })]);
    expect(res.status).toBe(413);
    expect(await statusOf(id)).toEqual(before);
  });

  it("un CLI anterior sigue: su heartbeat se acepta, recibe minCliVersion y sus usos entran", async () => {
    const { id } = await register("ana", "m-7");
    const old: Record<string, unknown> = {
      ...JSON.parse(
        readFileSync(new URL("../fixtures/old-heartbeat.json", import.meta.url), "utf8"),
      ),
      deviceId: id,
    };
    const { backfill: _, ...older } = old;
    // El de la última versión publicada, el de una anterior a D168 y uno con lo que se ignora mal formado.
    for (const body of [old, older, { ...old, collectors: "?", backfill: { since: 1 } }]) {
      const res = await call("ana", "POST", "/v1/devices/heartbeat", body);
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual({ minCliVersion: "0.3.0", resyncRequests: [] });
    }
    const status = await statusOf(id);
    expect(status).toMatchObject({ cliVersion: "0.5.1", tools: [] });
    const batch = [
      event(id, { initiator: "user" }),
      event(id, {
        tool: { kind: "opencode", version: "2.5.0" },
        provider: { raw: "litellm" },
        session: { externalId: "ses-oc" },
      }),
    ];
    expect(await json<IngestBody>(await ingest("ana", batch))).toMatchObject({
      accepted: 2,
      rejected: [],
    });
  });

  it("el heartbeat no usa collectors ni backfill: se guarda igual con esas columnas o sin ellas", async () => {
    // Base propia: borrar las columnas (lo hará P4.7) no puede verlo otro test.
    const own = await startTestDb();
    try {
      const app = await buildTestApp(own, { tokens: forge.tokens });
      const send = (method: string, path: string, body?: unknown) =>
        app.call(tokens.ana, method, path, body);
      const device = await json<{ id: string }>(
        await send("POST", "/v1/devices", {
          deviceId: null,
          label: "ana-pc",
          os: "linux",
          arch: "amd64",
          machineHash: sha("drop"),
        }),
      );
      const save = async (version: string) => {
        const res = await send("POST", "/v1/devices/heartbeat", {
          deviceId: device.id,
          cliVersion: version,
          tools: [tool()],
          discardedChannels: [],
          doctor: null,
        });
        expect(res.status).toBe(200);
        const list = await json<{ items: { status: { cliVersion: string } }[] }>(
          await send("GET", "/v1/me/devices"),
        );
        expect(list.items[0]?.status.cliVersion).toBe(version);
      };
      const columns = await own.pool.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'identity' AND table_name = 'device_status'
           AND column_name IN ('collectors', 'backfill')`,
      );
      expect(columns.rows).toHaveLength(2);
      await save("0.6.0");
      await own.pool.query(
        "ALTER TABLE identity.device_status DROP COLUMN collectors, DROP COLUMN backfill",
      );
      await save("0.6.1");
    } finally {
      await stopTestDb(own);
    }
  });

  it("heartbeat de un dispositivo de otra persona o revocado → 403", async () => {
    const luis = await register("luis", "m-5");
    const body = (deviceId: string) => ({
      deviceId,
      cliVersion: "0.3.1",
      tools: [],
      discardedChannels: [],
      doctor: null,
    });
    const forbidden = await call("ana", "POST", "/v1/devices/heartbeat", body(luis.id));
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({ type: "urn:forge:device-not-allowed" });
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
    const before = wakes();
    const first = await json<IngestBody>(await ingest("ana", batch));
    expect(first).toEqual({ accepted: 3, duplicated: 0, superseded: 0, rejected: [] });
    expect(wakes()).toBe(before + 1);
    const second = await json<IngestBody>(await ingest("ana", batch));
    expect(second).toEqual({ accepted: 0, duplicated: 3, superseded: 0, rejected: [] });
    // Un lote repetido no despierta a nadie: no hay nada nuevo que valorar.
    expect(wakes()).toBe(before + 1);

    const { rows } = await pool.query(
      "SELECT period, tok_cache_write_1h, person_id IS NOT NULL AS has_person FROM usage.usage_events WHERE event_id = $1",
      [batch[0]?.eventId],
    );
    expect(rows).toEqual([{ period: "2026-12", tok_cache_write_1h: "40", has_person: true }]);
  });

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
    const before = wakes();
    const res = await json<IngestBody>(await ingest("ana", fixed));
    expect(res).toEqual({ accepted: 0, duplicated: 0, superseded: 2, rejected: [] });
    expect(wakes()).toBe(before + 1);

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

  it("initiator user, de un CLI anterior, se guarda como agent, también al sustituir medidas", async () => {
    const stored = async (eventId: string) =>
      (
        await pool.query<{ initiator: string }>(
          "SELECT initiator FROM usage.usage_events WHERE event_id = $1",
          [eventId],
        )
      ).rows[0]?.initiator;
    const e = event(anaDevice, { initiator: "user" });
    expect(await json<IngestBody>(await ingest("ana", [e]))).toMatchObject({ accepted: 1 });
    expect(await stored(e.eventId)).toBe("agent");
    // Una fila guardada por la imagen anterior: la vuelve a mandar el CLI, con una revisión mayor.
    await pool.query("UPDATE usage.usage_events SET initiator = 'user' WHERE event_id = $1", [
      e.eventId,
    ]);
    expect(await json<IngestBody>(await ingest("ana", [{ ...e, parserRev: 2 }]))).toMatchObject({
      superseded: 1,
      rejected: [],
    });
    expect(await stored(e.eventId)).toBe("agent");
  });

  it("parserRev mayor con otro occurredAt → immutable_changed", async () => {
    const e = event(anaDevice);
    await ingest("ana", [e]);
    const res = await json<IngestBody>(
      await ingest("ana", [{ ...e, parserRev: 2, occurredAt: "2026-11-30T23:31:00Z" }]),
    );
    expect(res.rejected).toEqual([{ index: 0, eventId: e.eventId, reason: "immutable_changed" }]);
  });

  it("parserRev mayor tras dar de alta otra vez el equipo → superseded, con el primer deviceId (D114)", async () => {
    const e = event(anaDevice);
    await ingest("ana", [e]);
    const { id } = await register("ana", "again");
    const again = { ...e, deviceId: id, parserRev: 2, tokens: { ...e.tokens, output: 77 } };
    const res = await json<IngestBody>(await ingest("ana", [again]));
    expect(res).toMatchObject({ superseded: 1, rejected: [] });
    const { rows } = await pool.query(
      "SELECT device_id, tok_output, parser_rev FROM usage.usage_events WHERE event_id = $1",
      [e.eventId],
    );
    expect(rows).toEqual([{ device_id: anaDevice, tok_output: "77", parser_rev: 2 }]);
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
    const forbidden = await ingest("ana", [event(luisDevice)]);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({ type: "urn:forge:device-not-allowed" });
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

describe("Un uso que no vale no tumba el lote (P4.6a)", () => {
  let device: string;
  beforeAll(async () => {
    device = (await register("ana", "bad-usage")).id;
  });
  /** Texto que Postgres no puede comprimir. */
  const noise = (bytes: number) => randomBytes(bytes / 2).toString("hex");
  const context = { repo: "github.com/x/y", branch: "b", path: "~/y", pathKind: "posix" };
  const half = "a\ud83d";
  const MAX_INT4 = 2 ** 31 - 1;
  const NO_TOKENS = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite5m: 0,
    cacheWrite1h: 0,
    reasoning: 0,
  };

  it.each<[string, Record<string, unknown>, string]>([
    ["NUL en tool.version", { tool: { kind: "opencode", version: "2.5\0" } }, "tool.version"],
    ["NUL en session.externalId", { session: { externalId: "s\0" } }, "session.externalId"],
    [
      "NUL en session.parentExternalId",
      { session: { externalId: "s-nul", parentExternalId: "\0" } },
      "session.parentExternalId",
    ],
    ["NUL en provider.raw", { provider: { raw: "a\0b" } }, "provider.raw"],
    ["NUL en model.raw", { model: { raw: "\0m" } }, "model.raw"],
    ["NUL en context.repo", { context: { ...context, repo: "r\0" } }, "context.repo"],
    ["NUL en context.branch", { context: { ...context, branch: "b\0" } }, "context.branch"],
    ["NUL en context.path", { context: { ...context, path: "~/\0" } }, "context.path"],
    ["sustituto suelto en la sesión", { session: { externalId: half } }, "session.externalId"],
    ["sustituto suelto en la rama", { context: { ...context, branch: half } }, "context.branch"],
    ["sesión que no cabe en su índice", { session: { externalId: noise(4000) } }, "session"],
    ["rama que no cabe en su índice", { context: { ...context, branch: noise(4000) } }, "context"],
    ["texto de 1.025 bytes", { model: { raw: "m".repeat(1025) } }, "model.raw"],
    // 600 caracteres, 1.200 bytes: el tope es en bytes, como el del índice.
    ["texto de 1.200 bytes en 600 letras", { provider: { raw: "é".repeat(600) } }, "provider.raw"],
    ["parserRev de más de 32 bits", { parserRev: 2 ** 31 }, "parserRev"],
    ["contextLimit de más de 32 bits", { contextLimit: 2 ** 31 }, "contextLimit"],
    ["tokens de más de 32 bits", { tokens: { ...NO_TOKENS, cacheRead: 2 ** 31 } }, "cacheRead"],
    [
      "coste de más de un millón",
      { reported: { costUsd: 1_000_000.01, credits: null } },
      "costUsd",
    ],
    ["créditos de más de un millón", { reported: { costUsd: null, credits: 1e12 } }, "credits"],
    ["año 0", { occurredAt: "0000-06-01T00:00:00Z" }, "occurredAt"],
    ["año 1969", { occurredAt: "1969-12-31T23:59:59Z" }, "occurredAt"],
  ])("%s → invalid, y los demás entran", async (_, over, field) => {
    const bad = event(device, over);
    const res = await ingest("ana", [event(device), bad, event(device)]);
    expect(res.status).toBe(200);
    expect(await json<IngestBody>(res)).toEqual({
      accepted: 2,
      duplicated: 0,
      superseded: 0,
      rejected: [
        {
          index: 1,
          eventId: bad.eventId,
          reason: "invalid",
          detail: expect.stringContaining(field),
        },
      ],
    });
  });

  it("tampoco al sustituir medidas: lo guardado sigue igual", async () => {
    const e = event(device);
    await ingest("ana", [e]);
    const body = await json<IngestBody>(
      await ingest("ana", [{ ...e, parserRev: 2, model: { raw: "m\0" } }, event(device)]),
    );
    expect(body).toMatchObject({ accepted: 1, superseded: 0, rejected: [{ reason: "invalid" }] });
    const { rows } = await pool.query(
      "SELECT model_raw, parser_rev FROM usage.usage_events WHERE event_id = $1",
      [e.eventId],
    );
    expect(rows).toEqual([{ model_raw: "claude-sonnet-5-5", parser_rev: 1 }]);
  });

  it("lo más grande que se admite cabe, y un emoji entero también", async () => {
    const body = await json<IngestBody>(
      await ingest("ana", [
        event(device, {
          tool: { kind: `x${noise(1022)}`, version: "2.5 \u{1F600}" },
          session: { externalId: noise(1024), parentExternalId: noise(1024) },
          provider: { raw: noise(1024) },
          model: { raw: noise(1024) },
          context: { repo: noise(1024), branch: noise(1024), path: noise(1024), pathKind: "posix" },
          parserRev: MAX_INT4,
          contextLimit: MAX_INT4,
          durationMs: Number.MAX_SAFE_INTEGER,
          reported: { costUsd: 1_000_000, credits: Number.MIN_VALUE },
          occurredAt: "1970-01-01T00:00:00Z",
        }),
      ]),
    );
    expect(body).toMatchObject({ accepted: 1, rejected: [] });
  });

  it("lo que se admite se puede valorar: un importe enorme no para el barrido de los demás", async () => {
    const { pricing } = forge.modules;
    const valuation = createValuationModule({
      db: forge.db,
      usage: settledUsageHistory(forge.db),
      pricing,
      periods: createPeriodsModule({ db: forge.db }),
      sweeps: postgresSweepRecorder(forge.db, systemClock),
      clock: systemClock,
    });
    const at = { occurredAt: "2026-12-10T09:00:00Z", model: { raw: "claude-sonnet-5.5" } };
    const all = { ...NO_TOKENS };
    for (const kind of Object.keys(all) as (keyof typeof all)[]) all[kind] = MAX_INT4;
    const copilot = {
      tool: { kind: "copilot_cli", version: "1" },
      provider: { raw: "github-copilot" },
    };
    const sent = [
      event(device, { ...at, reported: { costUsd: 1_000_000, credits: null } }),
      event(device, { ...at, ...copilot, reported: { costUsd: null, credits: 1_000_000 } }),
      event(device, { ...at, tokens: all, speed: "fast" }),
      event(device, at),
    ];
    // Los dos que se colarían: el de 10^12 $ y el de los tokens sin tope.
    const huge = [
      event(device, { ...at, reported: { costUsd: 1e12, credits: null } }),
      event(device, { ...at, tokens: { ...all, output: Number.MAX_SAFE_INTEGER } }),
    ];
    const body = await json<IngestBody>(await ingest("ana", [...huge, ...sent]));
    expect(body).toMatchObject({ accepted: 4, rejected: [{ index: 0 }, { index: 1 }] });
    // Después de la ingesta: los tipos de cambio se guardan desde el uso más antiguo que haya.
    expect((await pricing.snapshot()).ok).toBe(true);
    await valuation.sweep();
    const { rows } = await pool.query(
      `SELECT e.event_id, v.units_method FROM usage.usage_events e
       JOIN valuation.valuations v ON v.usage_event_id = e.id
       WHERE e.event_id = ANY($1) ORDER BY array_position($1, e.event_id)`,
      [sent.map((e) => e.eventId)],
    );
    expect(rows.map((r) => r.units_method)).toEqual([
      "reported",
      "reported",
      "calculated",
      "calculated",
    ]);
  });
});

describe("Lo anterior al lanzamiento (D214)", () => {
  it("se rechaza con before_launch y lo demás del lote entra; el propio día, también", async () => {
    const { id: device } = await register("ana", "launch");
    const { id: luisDevice } = await register("luis", "launch");
    const eve = { occurredAt: "2026-11-30T22:59:59Z" };
    // Guardados antes de mover la fecha: uno de Ana y otro de Luis.
    const own = event(device, eve);
    const foreign = event(luisDevice, eve);
    await ingest("ana", [own]);
    await ingest("luis", [foreign]);

    const app = await buildTestApp(testDb as TestDb, {
      calendar: workCalendar([]),
      tokens: forge.tokens,
      launch: startOfDay("2026-12-01" as Day),
    });
    const send = async (events: unknown[]) =>
      json<IngestBody>(await app.call(tokens.ana, "POST", "/v1/ingest/events", { events }));
    const future = new Date(Date.now() + 2 * 3600_000).toISOString();
    const batch = [
      event(device, eve),
      event(device, { occurredAt: "2026-11-30T23:00:00Z" }), // las 00:00 del 1 en Madrid
      { ...event(device, eve), tokens: null },
      event(device, { occurredAt: future }),
      // Lo que ya estaba guardado tampoco se compara.
      own,
      { ...own, parserRev: 2 },
      { ...foreign, deviceId: device },
    ];
    const body = await send(batch);
    expect(body).toMatchObject({ accepted: 1, duplicated: 0, superseded: 0 });
    expect(body.rejected.map((r) => [r.index, r.reason])).toEqual([
      [0, "before_launch"],
      [2, "invalid"],
      [3, "clock"],
      [4, "before_launch"],
      [5, "before_launch"],
      [6, "before_launch"],
    ]);
    // Lo guardado antes ni se toca ni se borra.
    const { rows } = await pool.query(
      "SELECT parser_rev FROM usage.usage_events WHERE event_id = ANY($1)",
      [[own.eventId, foreign.eventId]],
    );
    expect(rows).toEqual([{ parser_rev: 1 }, { parser_rev: 1 }]);
  });
});

describe("Canales (D58)", () => {
  it("GET /v1/ingest/channels publica los canales que registra Forge", async () => {
    const body = await json<{ items: { toolKind: string; provider: string }[] }>(
      await call("ana", "GET", "/v1/ingest/channels"),
    );
    // El CLI prueba su filtro con este mismo fichero: si cambia un canal, cambia aquí.
    const fixture = new URL("../../../contracts/fixtures/channels.json", import.meta.url);
    expect(body).toEqual(JSON.parse(readFileSync(fixture, "utf8")));
    // Solo Claude Code admite cualquier proveedor. Con el comodín, el CLI enviaría lo que se gasta en
    // Copilot con una clave propia.
    const anyProvider = body.items.filter((i) => i.provider === "*").map((i) => i.toolKind);
    expect(anyProvider).toEqual(["claude_code"]);
  });

  it("(claude_code, github-copilot) → Copilot y (claude_code, anthropic) → Claude Enterprise", async () => {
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
    expect(await usage.subscriptionFor("opencode", "opencode-go")).toBeNull();
    // Codex (D213): el de terminal, con la cuenta de cada persona; el de VS Code, por Copilot.
    expect(await code("codex", "openai")).toBe("codex");
    expect(await code("codex", "github-copilot")).toBe("copilot");
    expect(await usage.subscriptionFor("codex", "azure")).toBeNull();
    // Copilot CLI y VS Code: solo lo que sirve GitHub; con una clave propia no lo paga Hiberus.
    for (const tool of ["copilot_cli", "copilot_vscode"]) {
      expect(await code(tool, "github-copilot")).toBe("copilot");
      expect(await usage.subscriptionFor(tool, "anthropic")).toBeNull();
      expect(await usage.subscriptionFor(tool, "openai")).toBeNull();
    }
  });
});
