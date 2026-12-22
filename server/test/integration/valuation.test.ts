// Aceptación de P2.2a con Postgres real: el barrido `valuation.value` valora lo ingerido sin pasos
// manuales, no cambia nada al repetirlo, no mueve el coste de un uso al llegar otros, revalora al
// decidir un alias o cambiar un precio por crédito, usa el FX publicado del viernes en fin de
// semana (D141) y no pierde un uso cuya transacción confirma tarde (cursor por xid, D143).
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPeriodsModule } from "../../src/modules/periods/index.ts";
import type { PricingModule } from "../../src/modules/pricing/index.ts";
import { createValuationModule, type ValuationModule } from "../../src/modules/valuation/index.ts";
import { postgresAuditRecorder } from "../../src/shared/audit/postgres.ts";
import { createDatabase, type Database } from "../../src/shared/db/client.ts";
import { type Clock, type Id, newId, periodOf } from "../../src/shared/kernel/index.ts";
import { postgresSweepRecorder } from "../../src/shared/sweeps/postgres.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";
import { fixtureCatalog, readFixture, testPricingModule } from "../support/pricing.ts";
import { settledUsageHistory } from "../support/usage.ts";

const COPILOT = "01938000-0000-7000-8000-000000000001";
const MANAGER = newId<"Person">();

/** Rutas de alias de Catálogo con una persona manager ya autenticada (lo hace `requirePerson`). */
const catalog = () =>
  new Hono<{ Variables: { current: { person: { id: Id<"Person"> } } } }>()
    .use(async (c, next) => {
      c.set("current", { person: { id: MANAGER } });
      await next();
    })
    .route("/", pricing.routes.modelAliases);

let testDb: TestDb | undefined;
let pool: pg.Pool;
let db: Database;
let pricing: PricingModule;
let valuation: ValuationModule;

const now = new Date("2026-12-10T17:00:00Z");
const clock: Clock = { now: () => new Date(now) };

interface EventInput {
  tool: string;
  provider: string;
  model: string;
  at: string;
  input?: number;
  output?: number;
  cacheWrite5m?: number;
  credits?: string;
  costUsd?: string;
  speed?: "standard" | "fast";
}

/**
 * Persona, dispositivo y sesión propios de cada test, y un sufijo para sus modelos y proveedores
 * nuevos: los alias se deciden por nombre, y un alias de un test no debe verse en otro.
 */
const world = async () => {
  const suffix = randomUUID().slice(0, 8);
  const person = randomUUID();
  const device = randomUUID();
  const session = randomUUID();
  await pool.query(
    `INSERT INTO usage.sessions (id, device_id, tool_kind, external_id, started_at, last_event_at)
     VALUES ($1, $2, 'claude_code', 's1', now(), now())`,
    [session, device],
  );
  const insertEvent = async (e: EventInput, client: pg.Pool | pg.PoolClient = pool) => {
    const id = newId<"UsageEvent">();
    await client.query(
      `INSERT INTO usage.usage_events (id, event_id, person_id, device_id, session_id, tool_kind,
         provider_raw, model_raw, occurred_at, period, tok_input, tok_output, tok_cache_read,
         tok_cache_write_5m, tok_cache_write_1h, tok_reasoning, reported_cost_usd,
         reported_credits, speed, parser_rev, estimated, ingested_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 0, $13, 0, 0, $14, $15, $16, 1,
         false, now())`,
      [
        id,
        `evt-${id}`,
        person,
        device,
        session,
        e.tool,
        e.provider,
        e.model,
        new Date(e.at),
        periodOf(new Date(e.at)),
        e.input ?? 1_000_000,
        e.output ?? 100_000,
        e.cacheWrite5m ?? 0,
        e.costUsd ?? null,
        e.credits ?? null,
        e.speed ?? "standard",
      ],
    );
    return id;
  };
  return { suffix, insertEvent };
};

const row = async (id: string) =>
  (
    await pool.query(
      `SELECT v.*, v.fx_rate_date::text AS fx_rate_date, c.cost_eur, c.usd_eur
       FROM valuation.valuations v
       LEFT JOIN reporting.v_event_costs c ON c.usage_event_id = v.usage_event_id
       WHERE v.usage_event_id = $1`,
      [id],
    )
  ).rows[0] as Record<string, string | number | null> | undefined;

const pendingOf = async (id: string) =>
  (await pool.query("SELECT * FROM valuation.pending_valuations WHERE usage_event_id = $1", [id]))
    .rows[0] as { reason: string; model_alias_id: string | null } | undefined;

/** Pendientes de toda la base por motivo (los dejan también otros tests del fichero). */
const pendingByReason = async (): Promise<Record<string, number>> =>
  Object.fromEntries(
    (
      await pool.query<{ reason: string; n: number }>(
        "SELECT reason, count(*)::int AS n FROM valuation.pending_valuations GROUP BY reason",
      )
    ).rows.map((r) => [r.reason, r.n]),
  );

/** Alias pendiente de Catálogo por su nombre. */
const pendingAlias = async (raw: string) => {
  const list = (await (await catalog().request("/?status=pending")).json()) as {
    items: { id: string; raw: string; unvaluedUses: number }[];
  };
  return list.items.find((a) => a.raw === raw);
};

/**
 * Barre hasta que no queda nada nuevo ni por revalorar: lo que dejan otros tests (y un cambio de
 * precios suyo) no entra en los recuentos del test que lo llama.
 */
const drain = async () => {
  for (;;) {
    const r = await valuation.sweep();
    if (r.changed === 0 && r.revalued === 0) return;
  }
};

beforeAll(async () => {
  testDb = await startTestDb();
  pool = testDb.pool;
  db = createDatabase(pool);
  const audit = postgresAuditRecorder(db, clock);
  const sweeps = postgresSweepRecorder(db, clock);
  const usage = settledUsageHistory(db);
  // Tarifas distintas para detectar si el canal de Copilot usa por error la tarifa nativa.
  const catalog: Record<"openai" | "github-copilot", { models: Record<string, unknown> }> =
    JSON.parse(readFixture("modelsdev/__fixtures__/api.json"));
  catalog.openai.models["gpt-6-luna"] = { name: "GPT-6 Luna", cost: { input: 1, output: 5 } };
  catalog["github-copilot"].models["gpt-6-luna"] = {
    name: "GPT-6 Luna",
    canonical_model_id: "openai/gpt-6-luna",
    cost: { input: 0.1, output: 0.5, cache_write: 0.125, cache_read: 0.01 },
  };
  pricing = testPricingModule({
    db,
    audit,
    clock,
    catalog: fixtureCatalog(catalog),
    oldest: async () => new Date("2026-11-23T09:00:00Z"),
    unvalued: { countByAlias: () => valuation.countByAlias() },
  });
  valuation = createValuationModule({
    db,
    usage,
    pricing,
    periods: createPeriodsModule({ db }),
    sweeps,
    clock,
  });
  const snapshot = await pricing.snapshot();
  if (!snapshot.ok) throw new Error(JSON.stringify(snapshot.error));
}, 120_000);

afterAll(async () => {
  await stopTestDb(testDb);
});

const copilot = (at: string, credits: string): EventInput => ({
  tool: "copilot_cli",
  provider: "github-copilot",
  model: "claude-sonnet-5.5",
  at,
  credits,
});
const claude = (at: string, model = "claude-sonnet-5.5"): EventInput => ({
  tool: "claude_code",
  provider: "anthropic",
  model,
  at,
});

describe("barrido valuation.value", () => {
  it("valora lo ingerido antes de desplegar, sin pasos manuales", async () => {
    const { suffix, insertEvent } = await world();
    await drain();
    const pendingBefore = await pendingByReason();
    const copilotReported = await insertEvent(copilot("2026-12-09T10:00:00Z", "12.5"));
    await insertEvent(copilot("2026-12-07T10:00:00Z", "100"));
    // Sábado 5 de diciembre: el BCE no publica; vale el del viernes 4 (D141).
    const claudeSaturday = await insertEvent(
      claude("2026-12-05T11:00:00Z", "claude-sonnet-5-5-20261015"),
    );
    const litellm = await insertEvent({
      tool: "opencode",
      provider: "litellm",
      model: "glm-5.3",
      at: "2026-12-09T12:00:00Z",
      costUsd: "0",
    });
    const mystery = await insertEvent({
      tool: "copilot_cli",
      provider: "github-copilot",
      model: `mystery-model-${suffix}`,
      at: "2026-12-09T12:00:00Z",
      credits: "1",
    });
    const unmapped = await insertEvent({
      tool: "kiro",
      provider: `aws-${suffix}`,
      model: "claude-sonnet-5.5",
      at: "2026-12-09T12:00:00Z",
    });

    const r = await valuation.sweep();
    expect(r.changed).toBe(6);
    expect(r.written).toBe(4);
    expect(r.pending).toEqual({
      ...pendingBefore,
      model_pending: (pendingBefore.model_pending ?? 0) + 1,
      no_subscription: (pendingBefore.no_subscription ?? 0) + 1,
    });

    expect(await row(copilotReported)).toMatchObject({
      subscription_id: COPILOT,
      model_id: "anthropic/claude-sonnet-5.5",
      units: "12.5",
      cost_usd: "0.125000",
      units_method: "reported",
      unit_price_usd: "0.010000",
      fx_rate_date: "2026-12-09",
      version: 1,
    });
    const saturday = await row(claudeSaturday);
    expect(saturday).toMatchObject({
      model_id: "anthropic/claude-sonnet-5.5",
      cost_usd: "3.000000",
      units_method: "calculated",
      fx_rate_date: "2026-12-04",
      // 1 / 1,0801 con 6 decimales; 3 $ × 0,925840.
      usd_eur: "0.925840",
      cost_eur: "2.777520",
    });
    expect(await row(litellm)).toMatchObject({
      model_id: "zhipuai/glm-5.3",
      cost_usd: "2.200000",
      units_method: "calculated",
    });
    expect(await pendingOf(mystery)).toMatchObject({ reason: "model_pending" });
    expect(await pendingOf(unmapped)).toMatchObject({ reason: "no_subscription" });
    const alias = await pendingAlias(`mystery-model-${suffix}`);
    expect((await valuation.countByAlias()).get(alias?.id ?? "")).toBe(1);
  });

  it("repetir el barrido no cambia nada", async () => {
    const { suffix, insertEvent } = await world();
    const reported = await insertEvent(copilot("2026-12-09T10:00:00Z", "12.5"));
    const mystery = await insertEvent({
      tool: "copilot_cli",
      provider: "github-copilot",
      model: `mystery-model-${suffix}`,
      at: "2026-12-09T12:00:00Z",
      credits: "1",
    });
    const unmapped = await insertEvent({
      tool: "kiro",
      provider: `aws-${suffix}`,
      model: "claude-sonnet-5.5",
      at: "2026-12-09T12:00:00Z",
    });
    await drain();
    expect(await pendingOf(mystery)).toBeDefined();
    expect(await pendingOf(unmapped)).toBeDefined();
    const pending = Object.values(await pendingByReason()).reduce((a, b) => a + b, 0);
    const r = await valuation.sweep();
    // Reintenta los pendientes (los dos suyos y los que dejaron otros tests) sin escribir nada.
    expect(r).toMatchObject({ changed: 0, written: 0, revalued: 0, retried: pending });
    expect((await row(reported))?.version).toBe(1);
  });

  it("el coste de un uso no cambia al llegar otros del mismo mes", async () => {
    const { insertEvent } = await world();
    const reported = await insertEvent(copilot("2026-12-09T10:00:00Z", "12.5"));
    await drain();
    expect(await row(reported)).toMatchObject({ cost_usd: "0.125000", version: 1 });
    await insertEvent(copilot("2026-12-09T15:00:00Z", "5000"));
    const r = await valuation.sweep();
    expect(r).toMatchObject({ changed: 1, written: 1 });
    expect(await row(reported)).toMatchObject({ cost_usd: "0.125000", version: 1 });
  });

  it("decidir un alias valora sus usos pendientes y lo quita de Catálogo", async () => {
    const { suffix, insertEvent } = await world();
    const mysteryId = await insertEvent({
      tool: "copilot_cli",
      provider: "github-copilot",
      model: `mystery-model-${suffix}`,
      at: "2026-12-09T12:00:00Z",
      credits: "1",
    });
    await drain();
    const mystery = await pendingAlias(`mystery-model-${suffix}`);
    expect(mystery?.unvaluedUses).toBe(1);
    const res = await catalog().request(`/${mystery?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "unpriced" }),
      headers: { "content-type": "application/json" },
    });
    expect(res.status).toBe(200);
    const r = await valuation.sweep();
    expect(r.written).toBe(1);
    expect(await row(mysteryId)).toMatchObject({
      units: "1",
      cost_usd: "0.010000",
      units_method: "reported",
      api_cost_usd: null,
      model_id: null,
    });
    expect(await pendingOf(mysteryId)).toBeUndefined();
    expect((await valuation.countByAlias()).has(mystery?.id ?? "")).toBe(false);
  });

  it("cambiar el precio por crédito revalora los usos desde su fecha, cada uno con el de su día", async () => {
    const { insertEvent } = await world();
    const reported = await insertEvent(copilot("2026-12-09T10:00:00Z", "12.5"));
    const early = await insertEvent(copilot("2026-12-07T10:00:00Z", "100"));
    await drain();
    await pool.query(
      `INSERT INTO pricing.subscription_unit_prices (subscription_id, unit_price_usd, valid_from)
       VALUES ($1, 0.02, '2026-12-08')`,
      [COPILOT],
    );
    try {
      const r = await valuation.sweep();
      expect(r.revalued).toBeGreaterThan(0);
      expect(await row(reported)).toMatchObject({
        cost_usd: "0.250000",
        unit_price_usd: "0.020000",
        version: 2,
      });
      // El 7 de diciembre, antes del cambio: sigue a 0,01 $ y sin versión nueva.
      expect(await row(early)).toMatchObject({ cost_usd: "1.000000", version: 1 });
    } finally {
      // El precio es de toda la base: se deja como estaba para los demás tests.
      await pool.query(
        `DELETE FROM pricing.subscription_unit_prices
         WHERE subscription_id = $1 AND valid_from = '2026-12-08'`,
        [COPILOT],
      );
      await drain();
    }
  });

  it("no pierde un uso cuya transacción confirma después de otra más nueva (D143)", async () => {
    const { insertEvent } = await world();
    await drain();
    const slow = await pool.connect();
    await slow.query("BEGIN");
    const late = await insertEvent(claude("2026-12-10T09:00:00Z"), slow);
    // Otra ingesta confirma mientras la primera sigue abierta: su xid es mayor.
    const fast = await insertEvent(claude("2026-12-10T09:05:00Z"));
    const first = await valuation.sweep();
    // Ninguna de las dos: la confirmada va detrás de una transacción abierta.
    expect(first.changed).toBe(0);
    expect(await row(fast)).toBeUndefined();
    await slow.query("COMMIT");
    slow.release();
    const second = await valuation.sweep();
    expect(second.changed).toBe(2);
    expect(await row(late)).toMatchObject({ cost_usd: "3.000000" });
    expect(await row(fast)).toMatchObject({ cost_usd: "3.000000" });
  });

  it("medidas sustituidas (D56): se revaloran aunque ya tuvieran valoración", async () => {
    const { insertEvent } = await world();
    const saturday = await insertEvent(
      claude("2026-12-05T11:00:00Z", "claude-sonnet-5-5-20261015"),
    );
    await drain();
    expect(await row(saturday)).toMatchObject({ cost_usd: "3.000000", version: 1 });
    await pool.query(
      `UPDATE usage.usage_events SET tok_input = 2000000, parser_rev = 2,
         measures_replaced_at = now(), change_xid = pg_current_xact_id() WHERE id = $1`,
      [saturday],
    );
    const r = await valuation.sweep();
    expect(r).toMatchObject({ changed: 1, written: 1 });
    expect(await row(saturday)).toMatchObject({ cost_usd: "5.000000", version: 2 });
  });

  it("Codex con Copilot calcula créditos con la tarifa del proveedor y sin duplicar la caché", async () => {
    const { insertEvent } = await world();
    const id = await insertEvent({
      tool: "codex",
      provider: "vscode-proxy",
      model: "gpt-6-luna",
      at: "2026-12-09T12:00:00Z",
      input: 3,
      cacheWrite5m: 36_451,
      output: 5,
    });
    await drain();
    expect(await row(id)).toMatchObject({
      subscription_id: COPILOT,
      unit: "credits",
      units_method: "calculated",
      units: "0.4559175",
      unit_price_usd: "0.010000",
      cost_usd: "0.004559",
      version: 1,
    });
  });

  it.each([
    { tool: "codex" },
    { tool: "opencode", costUsd: "0" },
    { tool: "opencode", costUsd: "0.12" },
  ])("ChatGPT en $tool con coste reportado $costUsd se imputa a tarifa API", async (source) => {
    const { insertEvent } = await world();
    const id = await insertEvent({
      ...source,
      provider: "openai",
      model: "gpt-5.3-codex",
      at: "2026-12-09T12:00:00Z",
    });
    await drain();
    expect(await pendingOf(id)).toBeUndefined();
    // 1 M de entrada × 1,75 $ + 0,1 M de salida × 14 $.
    const valued = await row(id);
    expect(valued).toMatchObject({
      subscription_id: "01938000-0000-7000-8000-000000000004",
      unit: "usd",
      units_method: "calculated",
      unit_price_usd: null,
      cost_usd: "3.150000",
      api_cost_usd: "3.150000",
      version: 1,
    });
    expect(valued?.price_version_id).toBe(valued?.api_price_version_id);
    expect((await valuation.sweep()).written).toBe(0);
  });

  it("un uso de hoy antes de que publique el BCE usa el último publicado, no el arrastrado (D141)", async () => {
    const { insertEvent } = await world();
    // Un snapshot de antes de las 16:00 deja hoy arrastrado; luego lo sustituirá el publicado.
    await pool.query(
      `INSERT INTO pricing.fx_rates (date, usd_eur, source) VALUES ('2026-12-11', 0.5, 'carried')`,
    );
    const today = await insertEvent(claude("2026-12-11T08:00:00Z"));
    await drain();
    expect(await row(today)).toMatchObject({ fx_rate_date: "2026-12-10", usd_eur: "0.921234" });
  });
});
