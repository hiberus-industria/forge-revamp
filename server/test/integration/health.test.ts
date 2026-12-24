// Aceptación de P2.4d (D105, D170–D172): GET /v1/admin/health y POST /v1/admin/resync-requests.
import { createHash } from "node:crypto";
import { PgBoss } from "pg-boss";
import { beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { fixedClock, workCalendar } from "../../src/shared/kernel/index.ts";
import { buildTestApp } from "../support/app.ts";
import { type TestTokens, testTokens } from "../support/jwt.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";

// Jueves 10 de diciembre de 2026, 10:00 en Madrid.
const NOW = new Date("2026-12-10T09:00:00Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

let tokens: TestTokens;

beforeAll(async () => {
  tokens = await testTokens();
});

/**
 * Base propia del test: Salud cuenta problemas de todo el equipo (dispositivos, trabajos, barridos),
 * así que cada test es dueño de todo lo que alimenta el contador.
 */
const freshEnv = async () => {
  const testDb: TestDb = await startTestDb();
  const { app } = await buildTestApp(testDb, {
    tokens,
    clock: fixedClock(NOW),
    calendar: workCalendar([]),
    minCliVersion: "0.3.0",
  });
  // La cola del worker (pg-boss), de la que Salud lee los trabajos fallidos.
  const boss = new PgBoss({ connectionString: testDb.url, schema: "pgboss" });
  await boss.start();
  onTestFinished(async () => {
    await boss.stop({ graceful: false });
    await stopTestDb(testDb);
  });
  return { pool: testDb.pool, app, boss };
};

let env: Awaited<ReturnType<typeof freshEnv>>;
beforeEach(async () => {
  env = await freshEnv();
});

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const as = (sub: string, manager = false) => tokens.as(sub, { manager });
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
type Tool = {
  toolKind: string;
  version: string | null;
  state?: "ok" | "no_telemetry" | "missing_calls";
  reason?: string;
  since?: string;
  detected?: boolean;
  malformed?: Record<string, number>;
};
const opencode: Tool = { toolKind: "opencode", version: "2.4.3" };
const claude: Tool = { toolKind: "claude_code", version: "2.1.341" };
const heartbeat = (
  token: string,
  deviceId: string,
  tools: Tool[],
  extra: { cliVersion?: string; resyncDone?: string[]; rejected?: unknown; doctor?: unknown } = {},
) =>
  call(token, "POST", "/v1/devices/heartbeat", {
    deviceId,
    cliVersion: extra.cliVersion ?? "0.3.0",
    tools: tools.map((t) => ({
      toolKind: t.toolKind,
      detected: t.detected ?? true,
      version: t.version,
      state: t.state ?? "ok",
      reason: t.reason ?? null,
      since: t.since ?? null,
      malformed: t.malformed ?? {},
      lastUseAt: null,
    })),
    discardedChannels: [],
    // Sin `rejected`, como un CLI anterior a D218.
    ...(extra.rejected ? { rejected: extra.rejected } : {}),
    doctor: extra.doctor ?? null,
    resyncDone: extra.resyncDone ?? [],
  });

type Health = {
  counter: number;
  tools: {
    toolKind: string;
    version: string | null;
    state: string;
    reason: string | null;
    devices: number;
    malformed: number;
    affected: { deviceLabel: string; since: string; diaryDaysLeft: number | null }[];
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

  it("dispositivos, herramientas, trabajos fallidos y barridos aparecen y suman lo que deben", async () => {
    const marta = await as("kc-marta", true);
    const javier = await as("kc-javier");
    // Un dispositivo sin heartbeat desde el lunes 7 por la mañana: martes y miércoles enteros.
    const offline = await register(javier, "javier-portatil");
    await heartbeat(javier, offline, [opencode]);
    await env.pool.query("UPDATE identity.device_status SET at = $1 WHERE device_id = $2", [
      new Date("2026-12-07T08:00:00Z"),
      offline,
    ]);
    // Otra persona a la que le faltan llamadas de Claude Code y que envía Copilot CLI a otro sitio.
    const lucia = await as("kc-lucia");
    const mac = await register(lucia, "lucia-mac");
    await heartbeat(lucia, mac, [
      {
        ...claude,
        state: "missing_calls",
        reason: "no_tokens",
        since: minutesAgo(4 * 24 * 60).toISOString(),
      },
      {
        toolKind: "copilot_cli",
        version: "1.0.9",
        state: "no_telemetry",
        reason: "other_destination",
        since: minutesAgo(60).toISOString(),
      },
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
          deviceId: mac,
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
    expect(h.tools).toEqual([
      expect.objectContaining({
        toolKind: "claude_code",
        version: "2.1.341",
        state: "missing_calls",
        reason: "no_tokens",
        devices: 1,
        affected: [expect.objectContaining({ deviceLabel: "lucia-mac", diaryDaysLeft: 26 })],
      }),
      expect.objectContaining({
        toolKind: "copilot_cli",
        reason: "other_destination",
        affected: [expect.objectContaining({ diaryDaysLeft: null })],
      }),
      expect.objectContaining({ toolKind: "opencode", state: "ok", reason: null, affected: [] }),
    ]);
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
    expect(h.rereadableTools).toEqual([
      "claude_code",
      "codex",
      "copilot_cli",
      "copilot_vscode",
      "opencode",
    ]);
    // Sin conexión + faltan llamadas + trabajo fallido + valoración atrasada; la telemetría que va a
    // otro sitio y el modelo sin decidir no suman.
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
    await heartbeat(javier, offline, [opencode]);
    await env.pool.query("UPDATE identity.device_status SET at = $1 WHERE device_id = $2", [
      new Date("2026-12-07T08:00:00Z"),
      offline,
    ]);
    expect((await health(marta)).devices.map((d) => d.label)).toContain("javier-portatil");
    const wsl = await register(javier, "javier-wsl");
    await heartbeat(javier, wsl, [opencode]);
    // Ahora javier tiene un dispositivo conectado: el portátil queda cubierto.
    expect((await health(marta)).devices.map((d) => d.label)).not.toContain("javier-portatil");
  });
});

describe("Herramientas por revisar (D104)", () => {
  const ago = (days: number) => minutesAgo(days * 24 * 60).toISOString();

  it("una fila por herramienta, versión, estado y motivo; lo más urgente, primero", async () => {
    const marta = await as("kc-marta", true);
    const pablo = await as("kc-pablo");
    const before = (await health(marta)).counter;
    const pc = await register(pablo, "pablo-pc");
    const mac = await register(pablo, "pablo-mac");
    const noTokens = { state: "missing_calls", reason: "no_tokens" } as const;
    await heartbeat(pablo, pc, [
      { ...claude, malformed: { bad_json: 2 } },
      { toolKind: "codex", version: "0.144.2", ...noTokens, since: ago(3) },
      { ...opencode, state: "no_telemetry", reason: "port_closed", since: ago(1) },
      { toolKind: "copilot_cli", version: "1.0.9", state: "no_telemetry", reason: "managed" },
      { toolKind: "copilot_vscode", version: null, detected: false },
    ]);
    await heartbeat(pablo, mac, [
      { ...claude, malformed: { bad_json: 1, bad_date: 1 } },
      { toolKind: "codex", version: "0.144.2", ...noTokens, since: ago(20) },
      { ...opencode, state: "missing_calls", reason: "sequence_gaps", since: ago(2) },
    ]);
    const h = await health(marta);
    expect(h.tools.map((t) => [t.toolKind, t.state, t.reason, t.devices])).toEqual([
      ["opencode", "no_telemetry", "port_closed", 1],
      ["codex", "missing_calls", "no_tokens", 2],
      ["opencode", "missing_calls", "sequence_gaps", 1],
      ["copilot_cli", "no_telemetry", "managed", 1],
      ["claude_code", "ok", null, 2],
    ]);
    expect(h.tools.find((t) => t.toolKind === "codex")?.affected).toMatchObject([
      { deviceLabel: "pablo-pc", diaryDaysLeft: 27 },
      { deviceLabel: "pablo-mac", diaryDaysLeft: 10 },
    ]);
    // Sin `since`, vale la hora del heartbeat: el servidor no exige que las tres cosas casen.
    expect(h.tools.find((t) => t.reason === "managed")?.affected[0]?.since).toBe(NOW.toISOString());
    expect(h.tools.find((t) => t.state === "ok")?.malformed).toBe(4);
    // Cada dispositivo cuenta una vez.
    expect(h.counter).toBe(before + 2);
  });

  it("no junta versiones ni motivos distintos; a igual estado, antes la de menos días de diario", async () => {
    const marta = await as("kc-marta", true);
    const pablo = await as("kc-pablo");
    const pc = await register(pablo, "pablo-pc");
    const mac = await register(pablo, "pablo-mac");
    const noTokens = { state: "missing_calls", reason: "no_tokens" } as const;
    const silent = { toolKind: "codex", version: "0.144.2", state: "no_telemetry" } as const;
    // `copilot_cli` 1.0.10 va antes que 1.0.9: es la mayor, aunque como texto sea al revés.
    await heartbeat(pablo, pc, [
      { ...silent, reason: "port_closed", since: ago(1) },
      { ...claude, ...noTokens, since: ago(2) },
      { toolKind: "copilot_cli", version: "1.0.9", ...noTokens, since: ago(5) },
      { ...opencode, reason: "managed" },
    ]);
    await heartbeat(pablo, mac, [
      { ...silent, reason: "config_missing", since: ago(1) },
      { ...opencode, ...noTokens, since: ago(25) },
      { toolKind: "copilot_cli", version: "1.0.10", ...noTokens, since: ago(5) },
    ]);
    const wsl = await register(pablo, "pablo-wsl");
    await heartbeat(pablo, wsl, [opencode]);
    const { tools } = await health(marta);
    expect(tools.map((t) => [t.toolKind, t.version, t.state, t.reason, t.devices])).toEqual([
      ["codex", "0.144.2", "no_telemetry", "port_closed", 1],
      ["codex", "0.144.2", "no_telemetry", "config_missing", 1],
      ["opencode", "2.4.3", "missing_calls", "no_tokens", 1],
      ["copilot_cli", "1.0.10", "missing_calls", "no_tokens", 1],
      ["copilot_cli", "1.0.9", "missing_calls", "no_tokens", 1],
      ["claude_code", "2.1.341", "missing_calls", "no_tokens", 1],
      // Un motivo que no casa con `ok` no parte la fila.
      ["opencode", "2.4.3", "ok", null, 2],
    ]);
  });

  it("la telemetría que va a otro sitio sale, pero no suma en ningún contador", async () => {
    const marta = await as("kc-marta", true);
    const before = await menuHealth(marta);
    const device = await register(marta, "marta-pc");
    await heartbeat(marta, device, [
      { ...claude, state: "no_telemetry", reason: "managed", since: ago(9) },
      { ...opencode, state: "no_telemetry", reason: "other_destination", since: ago(9) },
    ]);
    const settings = async () =>
      ((await (await call(marta, "GET", "/v1/me")).json()) as { counters: { settings: number } })
        .counters.settings;
    expect((await health(marta)).tools).toHaveLength(2);
    expect(await menuHealth(marta)).toBe(before);
    expect(await settings()).toBe(0);
    await heartbeat(marta, device, [
      { ...claude, state: "no_telemetry", reason: "config_missing", since: ago(9) },
    ]);
    expect(await menuHealth(marta)).toBe((before ?? 0) + 1);
    expect(await settings()).toBe(1);
  });

  it("forge doctor no repite una herramienta que ya sale por revisar; lo demás sigue saliendo", async () => {
    const marta = await as("kc-marta", true);
    const pablo = await as("kc-pablo");
    const device = await register(pablo, "pablo-pc");
    const fail = (id: string) => ({ id, status: "fail", code: "x" });
    const doctor = {
      checks: [fail("tool.opencode"), fail("tool.claude_code"), fail("opencode.litellm_prices")],
    };
    const checks = async () =>
      (await health(marta)).devices.flatMap((d) =>
        d.problems.flatMap((p) => (p as { checks?: string[] }).checks ?? []),
      );
    await heartbeat(
      pablo,
      device,
      [claude, { ...opencode, state: "no_telemetry", reason: "port_closed", since: ago(1) }],
      { doctor },
    );
    expect(await checks()).toEqual(["tool.claude_code", "opencode.litellm_prices"]);
    // Es lo único que falla: el dispositivo no sale, la herramienta sí.
    await heartbeat(
      pablo,
      device,
      [{ ...opencode, state: "no_telemetry", reason: "port_closed", since: ago(1) }],
      { doctor: { checks: [fail("tool.opencode")] } },
    );
    expect((await health(marta)).devices).toEqual([]);
  });
});

describe("Usos rechazados (D218)", () => {
  const oc = [opencode];
  const problems = async (token: string) =>
    (await health(token)).devices.map((d) => ({ label: d.label, problems: d.problems }));

  it("salen con su herramienta y su motivo sin sumar al contador, y caducan a los 30 días", async () => {
    const marta = await as("kc-marta", true);
    const pablo = await as("kc-pablo");
    const device = await register(pablo, "pablo-pc");
    const rejected = [{ toolKind: "opencode", reason: "clock", count: 2 }];
    await heartbeat(pablo, device, oc);
    const before = (await health(marta)).counter;
    expect((await heartbeat(pablo, device, oc, { rejected })).status).toBe(200);
    expect(await problems(marta)).toEqual([
      { label: "pablo-pc", problems: [{ kind: "rejected", usages: rejected }] },
    ]);
    expect((await health(marta)).counter).toBe(before);
    expect(await menuHealth(marta)).toBe(before);

    // El dispositivo deja de conectarse: lo que contaba su último heartbeat caduca igual.
    const lastSeen = (at: Date) =>
      env.pool.query("UPDATE identity.device_status SET at = $1 WHERE device_id = $2", [
        at,
        device,
      ]);
    const kinds = async () => (await problems(marta)).flatMap((d) => d.problems.map((p) => p.kind));
    await lastSeen(minutesAgo(30 * 24 * 60 - 1));
    expect(await kinds()).toEqual(["offline", "rejected"]);
    await lastSeen(minutesAgo(30 * 24 * 60));
    expect(await kinds()).toEqual(["offline"]);
  });

  it("un heartbeat sin rechazados, o de un CLI que no los manda, se acepta y no es un problema", async () => {
    const marta = await as("kc-marta", true);
    const pablo = await as("kc-pablo");
    const device = await register(pablo, "pablo-pc");
    const rejected = [{ toolKind: "opencode", reason: "http_413", count: 1 }];
    await heartbeat(pablo, device, oc, { rejected });
    expect(await problems(marta)).toHaveLength(1);
    expect((await heartbeat(pablo, device, oc, { rejected: [] })).status).toBe(200);
    expect(await problems(marta)).toEqual([]);
    await heartbeat(pablo, device, oc, { rejected });
    expect((await heartbeat(pablo, device, oc)).status).toBe(200);
    expect(await problems(marta)).toEqual([]);
  });

  it("un motivo que no es un código → 400", async () => {
    const pablo = await as("kc-pablo");
    const device = await register(pablo, "pablo-pc");
    const res = await heartbeat(pablo, device, oc, {
      rejected: [{ toolKind: "opencode", reason: "No se pudo leer el uso", count: 1 }],
    });
    expect(res.status).toBe(400);
  });
});

describe("Relecturas (D104, D170)", () => {
  it("una relectura de opencode llega solo a los dispositivos con opencode y queda hecha al confirmarla", async () => {
    const marta = await as("kc-marta", true);
    const pablo = await as("kc-pablo");
    const withOpencode = await register(pablo, "pablo-oc");
    await heartbeat(pablo, withOpencode, [opencode]);
    const claudeOnly = await register(pablo, "pablo-claude");
    await heartbeat(pablo, claudeOnly, [claude]);
    const oldCli = await register(pablo, "pablo-viejo");
    await heartbeat(pablo, oldCli, [opencode], { cliVersion: "0.2.0" });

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
    const reply = async (id: string, tools: Tool[], done: string[] = []) =>
      (await (await heartbeat(pablo, id, tools, { resyncDone: done })).json()) as {
        resyncRequests: { id: string; toolKind: string }[];
      };
    const oc = [opencode];
    expect((await reply(withOpencode, oc)).resyncRequests.map((r) => r.id)).toEqual([created.id]);
    expect((await reply(claudeOnly, [claude])).resyncRequests).toEqual([]);

    // El siguiente heartbeat la confirma.
    expect((await reply(withOpencode, oc, [created.id])).resyncRequests).toEqual([]);
    const progress = (await health(marta)).resyncs.find((r) => r.id === created.id);
    expect(progress?.done).toBe(1);
    expect(progress?.total).toBe(created.total);
    expect(progress?.missing.map((m) => m.state)).toContain("old_cli");
  });

  it("se puede pedir de cualquier herramienta, también de Copilot en VS Code y de Codex", async () => {
    const marta = await as("kc-marta", true);
    const device = await register(marta, "marta-pc");
    await heartbeat(marta, device, [
      { toolKind: "copilot_vscode", version: "1.150.0" },
      { toolKind: "codex", version: "0.144.2" },
    ]);
    for (const toolKind of ["copilot_vscode", "codex"]) {
      const res = await call(marta, "POST", "/v1/admin/resync-requests", {
        toolKind,
        since: "2026-12-01",
        minCliVersion: "0.3.0",
        reason: "Tabla corregida",
      });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ toolKind, total: 1 });
    }
  });

  it("422 sin dispositivos con esa herramienta; 400 con una versión mínima no válida", async () => {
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
