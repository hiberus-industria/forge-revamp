// Aceptación de P2.1b con Postgres real: carga inicial de precios y tipos de cambio, priceAt y
// unitPriceAt en una fecha pasada, coincidencia de alias (D139), sus transiciones (D140) y la API
// de Catálogo (solo managers).
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { translateModelsDev } from "../../src/integrations/modelsdev/translator.ts";
import type { ModelId, SubscriptionId } from "../../src/modules/pricing/index.ts";
import {
  type Clock,
  type Day,
  parseDay,
  periodOf,
  workCalendar,
} from "../../src/shared/kernel/index.ts";
import { buildTestApp } from "../support/app.ts";
import { type TestTokens, testTokens } from "../support/jwt.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";
import { fixtureFx, readFixture } from "../support/pricing.ts";

const COPILOT = "01938000-0000-7000-8000-000000000001" as SubscriptionId;
const CLAUDE_ENTERPRISE = "01938000-0000-7000-8000-000000000002" as SubscriptionId;
const LITELLM = "01938000-0000-7000-8000-000000000003";

// Cada test tiene su base: precios, tipos de cambio y alias son de todo el catálogo, y la carga
// inicial o el contador del menú solo se pueden probar sobre una base que el test controla.
let keys: TestTokens;

const day = (s: string): Day => parseDay(s) ?? (s as Day);

type ApiJson = Record<
  string,
  { models: Record<string, { name?: string; cost?: { input: number; output?: number } }> }
>;
const apiJson = () => JSON.parse(readFixture("modelsdev/__fixtures__/api.json")) as ApiJson;

beforeAll(async () => {
  keys = await testTokens();
});

/** El consumo más antiguo de la base: un uso en esa fecha (la carga inicial empieza en él). */
const usageAt = async (pool: pg.Pool, at: Date) => {
  const session = randomUUID();
  const device = randomUUID();
  await pool.query(
    `INSERT INTO usage.sessions (id, device_id, tool_kind, external_id, started_at, last_event_at)
     VALUES ($1, $2, 'claude_code', $3, $4, $4)`,
    [session, device, session, at],
  );
  const id = randomUUID();
  await pool.query(
    `INSERT INTO usage.usage_events (id, event_id, person_id, device_id, session_id, tool_kind,
       provider_raw, model_raw, occurred_at, period, tok_input, tok_output, tok_cache_read,
       tok_cache_write_5m, tok_cache_write_1h, tok_reasoning, speed, parser_rev, estimated,
       ingested_at)
     VALUES ($1, $2, $3, $4, $5, 'claude_code', 'anthropic', 'claude-sonnet', $6, $7, 1, 1, 0, 0,
       0, 0, 'standard', 1, false, now())`,
    [id, `evt-${id}`, randomUUID(), device, session, at, periodOf(at)],
  );
};

/** Cuerpo JSON con la forma que el test espera (la valida el propio `expect`). */
const json = async <T>(res: Response): Promise<T> => (await res.json()) as T;
type Me = { counters: { catalog: number } };
type Items<T> = { items: T[] };

/**
 * Base propia del test con pricing y la API montados. «Hoy» es un día en Madrid a las 18:00
 * (`setNow` lo mueve); `setCatalog` cambia lo que devuelve models.dev.
 */
const freshEnv = async (
  // El consumo más antiguo: lunes 23 de noviembre (el fixture del BCE empieza el viernes 20).
  oldest = new Date("2026-11-23T09:00:00Z"),
) => {
  const testDb: TestDb = await startTestDb();
  onTestFinished(() => stopTestDb(testDb));
  const pool = testDb.pool;
  await usageAt(pool, oldest);
  let now = new Date("2026-12-10T17:00:00Z");
  const clock: Clock = { now: () => new Date(now) };
  let catalogBody = apiJson();
  const fxCalls: string[] = [];
  const app = await buildTestApp(testDb, {
    tokens: keys,
    clock,
    calendar: workCalendar([]),
    priceCatalog: { fetch: async () => translateModelsDev(catalogBody) },
    fx: fixtureFx(fxCalls),
  });
  const { db } = app;
  const { pricing } = app.modules;
  const tokens = {
    manager: await keys.as("marta", { roles: ["forge-manager"] }),
    user: await keys.as("ana"),
  };
  const call = async (path: string, who: "manager" | "user", init: RequestInit = {}) =>
    app.app.request(path, {
      ...init,
      headers: {
        authorization: `Bearer ${tokens[who]}`,
        "content-type": "application/json",
        ...init.headers,
      },
    });
  return {
    pool,
    db,
    clock,
    pricing,
    fxCalls,
    call,
    setNow: (d: Date) => {
      now = d;
    },
    setCatalog: (body: ApiJson) => {
      catalogBody = body;
    },
  };
};

/** Base propia con la carga inicial ya hecha (el 10 de diciembre). */
const loadedEnv = async () => {
  const env = await freshEnv();
  const loaded = await env.pricing.snapshot();
  if (!loaded.ok) throw new Error(loaded.error.reason);
  return env;
};

describe("pricing.snapshot", () => {
  it("carga inicial: precios desde el consumo más antiguo y ningún día sin tipo de cambio", async () => {
    const { pricing, pool, fxCalls } = await freshEnv();
    const result = await pricing.snapshot();
    if (!result.ok) throw new Error(result.error.reason);
    expect(result.value).toMatchObject({
      initialLoad: true,
      fxDaysMissing: 0,
      missingProviders: [],
    });
    expect(result.value.priceVersions).toBeGreaterThan(10);
    expect(fxCalls).toEqual(["recent"]);

    const { rows } = await pool.query<{ min: string; n: string }>(
      "SELECT min(valid_from)::text AS min, count(*)::text AS n FROM pricing.price_versions",
    );
    expect(rows[0]?.min).toBe("2026-11-23");
    const fx = await pool.query<{ date: string; source: string; usd_eur: string }>(
      "SELECT date::text, source, usd_eur::text FROM pricing.fx_rates ORDER BY date",
    );
    // Del 23 de noviembre al 10 de diciembre, los 18 días, con los fines de semana arrastrados.
    expect(fx.rows).toHaveLength(18);
    expect(fx.rows.find((r) => r.date === "2026-11-28")?.source).toBe("carried");
    expect(fx.rows.find((r) => r.date === "2026-12-10")).toEqual({
      date: "2026-12-10",
      source: "published",
      usd_eur: "0.921234",
    });
  });

  it("repetirlo el mismo día no duplica nada", async () => {
    const { pricing } = await loadedEnv();
    const result = await pricing.snapshot();
    expect(result.ok && result.value).toMatchObject({ priceVersions: 0, initialLoad: false });
  });

  it("un cambio de precio es una versión nueva desde el día que se detecta (D137)", async () => {
    const { pricing, setNow, setCatalog } = await loadedEnv();
    setNow(new Date("2026-12-11T17:00:00Z"));
    const changed = apiJson();
    const sonnet = changed.anthropic?.models["claude-sonnet-5-5"];
    if (!sonnet?.cost) throw new Error("fixture");
    sonnet.cost.input = 2.5;
    setCatalog(changed);
    const result = await pricing.snapshot();
    expect(result.ok && result.value.priceVersions).toBe(1);

    const sonnetId = "anthropic/claude-sonnet-5.5" as ModelId;
    const before = await pricing.reference.priceAt(sonnetId, "anthropic", day("2026-12-01"));
    const after = await pricing.reference.priceAt(sonnetId, "anthropic", day("2026-12-11"));
    expect(before?.components.input).toBe("2");
    expect(before?.validFrom).toBe("2026-11-23");
    expect(after?.components.input).toBe("2.5");
    expect(after?.validFrom).toBe("2026-12-11");
    // El 11 aún no está en el fichero del BCE: vale el del 10, arrastrado.
    expect(await pricing.reference.fxRateAt(day("2026-12-11"))).toMatchObject({
      usdEur: "0.921234",
      source: "carried",
    });
  });
});

describe("resolveModel (D139, D140)", () => {
  it("claude-sonnet-5-5-20261015 → anthropic/claude-sonnet-5.5 (auto)", async () => {
    const { pricing, pool } = await loadedEnv();
    const alias = await pricing.resolveModel({
      raw: "claude-sonnet-5-5-20261015",
      toolKind: "claude_code",
      subscriptionId: CLAUDE_ENTERPRISE,
    });
    expect(alias).toMatchObject({ status: "auto", modelId: "anthropic/claude-sonnet-5.5" });
    const { rows } = await pool.query(
      "SELECT vendor, display_name, api_price_provider, context_window FROM pricing.models WHERE id = $1",
      ["anthropic/claude-sonnet-5.5"],
    );
    expect(rows[0]).toEqual({
      vendor: "anthropic",
      display_name: "Claude Sonnet 5.5",
      api_price_provider: "anthropic",
      context_window: 1_000_000,
    });
  });

  it("glm-5.3 por LiteLLM tiene la tarifa API de TensorX", async () => {
    const { pricing, pool } = await loadedEnv();
    await pricing.resolveModel({
      raw: "glm-5.3",
      toolKind: "opencode",
      subscriptionId: LITELLM as SubscriptionId,
    });
    const { rows } = await pool.query(
      "SELECT api_price_provider FROM pricing.models WHERE id = $1",
      ["zhipuai/glm-5.3"],
    );
    expect(rows[0]?.api_price_provider).toBe("tensorx");
  });

  it("lo desconocido queda pending, es idempotente y cuenta en el menú", async () => {
    const { pricing, call } = await loadedEnv();
    const first = await pricing.resolveModel({
      raw: "copilot-nes-pandia-25",
      toolKind: "copilot_vscode",
      subscriptionId: COPILOT,
    });
    const again = await pricing.resolveModel({
      raw: "copilot-nes-pandia-25",
      toolKind: "copilot_cli",
      subscriptionId: COPILOT,
    });
    expect(first).toMatchObject({ status: "pending", modelId: null });
    expect(again.id).toBe(first.id);
    const me = await json<Me>(await call("/v1/me", "manager"));
    expect(me.counters.catalog).toBe(1);
  });

  it("un pending pasa a auto cuando la fuente publica el modelo", async () => {
    const { pricing, setCatalog } = await loadedEnv();
    await pricing.resolveModel({ raw: "kimi-k9", toolKind: "opencode", subscriptionId: null });
    const body = apiJson();
    body.moonshotai = { models: { "kimi-k9": { name: "Kimi K9", cost: { input: 1, output: 3 } } } };
    setCatalog(body);
    await pricing.snapshot();
    const alias = await pricing.resolveModel({
      raw: "kimi-k9",
      toolKind: "opencode",
      subscriptionId: null,
    });
    expect(alias).toMatchObject({ status: "auto", modelId: "moonshotai/kimi-k9" });
  });
});

describe("API de Catálogo", () => {
  it("solo managers", async () => {
    const { call } = await freshEnv();
    for (const path of ["/v1/model-aliases", "/v1/subscriptions", "/v1/models?q=claude"]) {
      expect((await call(path, "user")).status).toBe(403);
    }
  });

  it("lista los pending y un manager decide: modelo conocido o sin precio", async () => {
    const { pricing, pool, call } = await loadedEnv();
    // Un alias que ninguna fuente conoce: pending.
    await pricing.resolveModel({
      raw: "copilot-nes-pandia-25",
      toolKind: "copilot_vscode",
      subscriptionId: COPILOT,
    });
    const res = await call("/v1/model-aliases?status=pending", "manager");
    expect(res.status).toBe(200);
    const { items } = await json<Items<{ id: string }>>(res);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      raw: "copilot-nes-pandia-25",
      status: "pending",
      model: null,
    });
    const aliasId = items[0]?.id ?? "";

    const search = await json<Items<unknown>>(await call("/v1/models?q=mai-code", "manager"));
    expect(search.items).toContainEqual({
      id: "microsoft/mai-code-2-flash",
      name: expect.any(String),
    });

    const unknown = await call(`/v1/model-aliases/${aliasId}`, "manager", {
      method: "PATCH",
      body: JSON.stringify({ status: "confirmed", modelId: "nadie/nada" }),
    });
    expect(unknown.status).toBe(422);

    const confirmed = await call(`/v1/model-aliases/${aliasId}`, "manager", {
      method: "PATCH",
      body: JSON.stringify({ status: "confirmed", modelId: "microsoft/mai-code-2-flash" }),
    });
    expect(await confirmed.json()).toMatchObject({
      status: "confirmed",
      model: { id: "microsoft/mai-code-2-flash" },
    });

    const unpriced = await call(`/v1/model-aliases/${aliasId}`, "manager", {
      method: "PATCH",
      body: JSON.stringify({ status: "unpriced" }),
    });
    expect(await unpriced.json()).toMatchObject({ status: "unpriced", model: null });

    const audit = await pool.query(
      "SELECT count(*)::int AS n FROM shared.audit_log WHERE action = 'pricing.decideAlias'",
    );
    expect(audit.rows[0]?.n).toBe(2);
    expect((await json<Me>(await call("/v1/me", "manager"))).counters.catalog).toBe(0);
    expect((await call("/v1/model-aliases?status=raro", "manager")).status).toBe(400);
  });

  it("suscripciones: el seed y un precio por crédito nuevo desde una fecha", async () => {
    const { pricing, call } = await freshEnv();
    const list = await json<Items<{ code: string; paidByCompany: boolean }>>(
      await call("/v1/subscriptions", "manager"),
    );
    // Codex de terminal es la única que no paga Hiberus (D213).
    expect(list.items.filter((s) => !s.paidByCompany)).toEqual([
      expect.objectContaining({ code: "codex", name: "Codex", unit: "usd", unitPrices: [] }),
    ]);
    const copilot = list.items.find((s) => s.code === "copilot");
    expect(copilot).toMatchObject({
      unit: "credits",
      currentUnitPriceUsd: "0.01",
      unitPrices: [{ validFrom: "2026-06-01", unitPriceUsd: "0.01" }],
    });

    const created = await call(`/v1/subscriptions/${COPILOT}/unit-prices`, "manager", {
      method: "POST",
      body: JSON.stringify({ validFrom: "2026-12-01", unitPriceUsd: "0.012" }),
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      currentUnitPriceUsd: "0.012",
      unitPrices: [
        { validFrom: "2026-12-01", unitPriceUsd: "0.012" },
        { validFrom: "2026-06-01", unitPriceUsd: "0.01" },
      ],
    });
    expect((await pricing.reference.unitPriceAt(COPILOT, day("2026-11-30")))?.unitPriceUsd).toBe(
      "0.01",
    );
    expect((await pricing.reference.unitPriceAt(COPILOT, day("2026-12-05")))?.unitPriceUsd).toBe(
      "0.012",
    );

    const usd = await call(`/v1/subscriptions/${CLAUDE_ENTERPRISE}/unit-prices`, "manager", {
      method: "POST",
      body: JSON.stringify({ validFrom: "2026-12-01", unitPriceUsd: "1" }),
    });
    expect(usd.status).toBe(422);
    const bad = await call(`/v1/subscriptions/${COPILOT}/unit-prices`, "manager", {
      method: "POST",
      body: JSON.stringify({ validFrom: "2026-02-30", unitPriceUsd: "0.01" }),
    });
    expect(bad.status).toBe(400);
  });
});

describe("carga inicial con un hueco de más de 90 días", () => {
  it("pide el histórico completo", async () => {
    const { pricing, fxCalls: calls } = await freshEnv(new Date("2026-08-01T09:00:00Z"));
    const result = await pricing.snapshot();
    expect(calls).toEqual(["history"]);
    // El fixture empieza el 20 de noviembre: lo anterior sigue sin tipo y se cuenta.
    expect(result.ok && result.value.fxDaysMissing).toBeGreaterThan(100);
  });
});
