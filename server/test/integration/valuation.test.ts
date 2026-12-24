// Aceptación de P2.2a con Postgres real: el barrido `valuation.value` valora lo ingerido sin pasos
// manuales, no cambia nada al repetirlo, no mueve el coste de un uso al llegar otros, revalora al
// decidir un alias o cambiar un precio por crédito, usa el FX publicado del viernes en fin de
// semana (D141) y no pierde un uso cuya transacción confirma tarde (cursor por xid, D143). Y de
// P5.6b: un modelo decidido a mano tiene la tarifa API del que se reconoce solo (D139).
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPeriodsModule } from "../../src/modules/periods/index.ts";
import type { PricingModule } from "../../src/modules/pricing/index.ts";
import { createValuationModule, type ValuationModule } from "../../src/modules/valuation/index.ts";
import { postgresAuditRecorder } from "../../src/shared/audit/postgres.ts";
import { createDatabase, type Database, MIGRATIONS_FOLDER } from "../../src/shared/db/client.ts";
import { type Clock, type Id, newId, periodOf } from "../../src/shared/kernel/index.ts";
import { postgresSweepRecorder } from "../../src/shared/sweeps/postgres.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";
import { testPricingModule } from "../support/pricing.ts";
import { settledUsageHistory } from "../support/usage.ts";

const COPILOT = "01938000-0000-7000-8000-000000000001";
const CODEX = "01938000-0000-7000-8000-000000000004";
const LITELLM = "01938000-0000-7000-8000-000000000003";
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
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 0, 0, 0, 0, $13, $14, $15, 1,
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
  pricing = testPricingModule({
    db,
    audit,
    clock,
    oldest: async () => new Date("2026-11-23T09:00:00Z"),
    unvalued: { countByAlias: () => valuation.countByAlias() },
    aliasUses: { mainSubscription: (alias) => valuation.mainSubscription(alias) },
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

const litellm = (model: string, costUsd: string | null = "0.5"): EventInput => ({
  tool: "opencode",
  provider: "litellm",
  model,
  at: "2026-12-09T12:00:00Z",
  ...(costUsd === null ? {} : { costUsd }),
});

/** Un modelo que publican su fabricante (1 $ y 2 $ por millón) y TensorX (3 $ y 4 $). */
const publishModel = async (key: string, openWeights: boolean): Promise<string> => {
  const id = `acme/${key}`;
  for (const [provider, input, output] of [
    ["acme", 1, 2],
    ["tensorx", 3, 4],
  ] as const) {
    await pool.query(
      `INSERT INTO pricing.catalog_models (provider, model_key, match_key, model_id, canonical_raw,
         canonical_declared, name, open_weights, priced, last_seen_on)
       VALUES ($1, $2, $2, $3, $3, true, $2, $4, true, '2026-12-10')`,
      [provider, key, id, openWeights],
    );
    await pool.query(
      `INSERT INTO pricing.price_versions (id, provider, model_key, input, output, valid_from, source_hash)
       VALUES ($1, $2, $3, $4, $5, '2026-06-01', 'test')`,
      [randomUUID(), provider, key, input, output],
    );
  }
  return id;
};

const providerOf = async (modelId: string) =>
  (
    await pool.query<{ p: string }>(
      "SELECT api_price_provider AS p FROM pricing.models WHERE id = $1",
      [modelId],
    )
  ).rows[0]?.p;

const confirmAlias = async (raw: string, modelId: string) => {
  const alias = await pendingAlias(raw);
  const res = await catalog().request(`/${alias?.id}`, {
    method: "PATCH",
    body: JSON.stringify({ status: "confirmed", modelId }),
    headers: { "content-type": "application/json" },
  });
  expect(res.status).toBe(200);
};

describe("tarifa API de un modelo decidido a mano (D139)", () => {
  it("es la misma que si se reconoce solo, y no cambia el coste que reporta la herramienta", async () => {
    const { suffix, insertEvent } = await world();
    const auto = await publishModel(`auto-${suffix}`, true);
    const decided = await publishModel(`decided-${suffix}`, true);
    const recognized = await insertEvent(litellm(`auto-${suffix}`));
    const byHand = await insertEvent(litellm(`team-model-${suffix}`));
    const unreported = await insertEvent(litellm(`team-model-${suffix}`, null));
    // Otra suscripción con menos usos no decide.
    await insertEvent({ ...copilot("2026-12-09T10:00:00Z", "1"), model: `team-model-${suffix}` });
    await drain();
    await confirmAlias(`team-model-${suffix}`, decided);
    await drain();
    expect(await providerOf(auto)).toBe("tensorx");
    expect(await providerOf(decided)).toBe("tensorx");
    // 1 M × 3 $ + 0,1 M × 4 $.
    expect(await row(recognized)).toMatchObject({ cost_usd: "0.500000", api_cost_usd: "3.400000" });
    expect(await row(byHand)).toMatchObject({ cost_usd: "0.500000", api_cost_usd: "3.400000" });
    expect(await row(unreported)).toMatchObject({ cost_usd: "3.400000", api_cost_usd: "3.400000" });
  });

  it("es la del fabricante si la suscripción que más lo usa no tiene proveedor de respaldo", async () => {
    const { suffix, insertEvent } = await world();
    const model = await publishModel(`claude-side-${suffix}`, true);
    const raw = `side-model-${suffix}`;
    await insertEvent(claude("2026-12-09T10:00:00Z", raw));
    await insertEvent(claude("2026-12-09T11:00:00Z", raw));
    await insertEvent(litellm(raw));
    await drain();
    await confirmAlias(raw, model);
    expect(await providerOf(model)).toBe("acme");
  });

  it("un alias propio de una herramienta no cuenta en el general, y al revés", async () => {
    const { suffix, insertEvent } = await world();
    const raw = `split-model-${suffix}`;
    await insertEvent(litellm(raw));
    await insertEvent({ ...copilot("2026-12-09T10:00:00Z", "1"), model: raw });
    await insertEvent({ ...copilot("2026-12-09T11:00:00Z", "1"), model: raw });
    await pool.query(
      `INSERT INTO pricing.model_aliases (id, raw, tool_kind, status)
       VALUES ($1, $2, 'copilot_cli', 'unpriced')`,
      [randomUUID(), raw],
    );
    expect(await valuation.mainSubscription({ raw, toolKind: null })).toBe(LITELLM);
    expect(await valuation.mainSubscription({ raw, toolKind: "copilot_cli" })).toBe(COPILOT);
    expect(await valuation.mainSubscription({ raw: `nadie-${suffix}`, toolKind: null })).toBeNull();
  });

  it("la migración 0019 la corrige en los ya decididos y revalora los meses abiertos", async () => {
    const { suffix, insertEvent } = await world();
    /** Un modelo decidido con la tarifa de su fabricante, y un uso suyo. */
    const decidedBefore = async (name: string, openWeights: boolean, use: EventInput) => {
      const id = await publishModel(`${name}-${suffix}`, openWeights);
      await pool.query(
        `INSERT INTO pricing.models (id, vendor, display_name, api_price_provider)
         VALUES ($1, 'acme', $1, 'acme')`,
        [id],
      );
      await pool.query(
        `INSERT INTO pricing.model_aliases (id, raw, model_id, status) VALUES ($1, $2, $3, 'confirmed')`,
        [randomUUID(), use.model, id],
      );
      return { id, use: await insertEvent(use) };
    };
    const open = await decidedBefore("open", true, litellm(`raw-open-${suffix}`));
    const closed = await decidedBefore("closed", false, litellm(`raw-closed-${suffix}`));
    const viaClaude = await decidedBefore(
      "claude",
      true,
      claude("2026-12-09T10:00:00Z", `raw-claude-${suffix}`),
    );
    await drain();
    expect(await row(open.use)).toMatchObject({ cost_usd: "0.500000", api_cost_usd: "1.200000" });

    const migration = readFileSync(
      join(MIGRATIONS_FOLDER, "0019_decided_models_price_provider.sql"),
      "utf8",
    );
    await pool.query(migration);
    expect(await providerOf(open.id)).toBe("tensorx");
    expect(await providerOf(closed.id)).toBe("acme");
    expect(await providerOf(viaClaude.id)).toBe("acme");

    expect((await valuation.sweep()).revalued).toBeGreaterThan(0);
    expect(await row(open.use)).toMatchObject({
      cost_usd: "0.500000",
      api_cost_usd: "3.400000",
      version: 2,
    });
    expect(await row(closed.use)).toMatchObject({ api_cost_usd: "1.200000", version: 1 });
  });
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

  it("Codex: 0 € con su tarifa API en la terminal; créditos de Copilot en VS Code (D213)", async () => {
    const { insertEvent } = await world();
    const codex = (provider: string) =>
      insertEvent({
        tool: "codex",
        provider,
        model: "gpt-5.3-codex",
        at: "2026-12-09T10:00:00Z",
      });
    const terminal = await codex("openai");
    const vscode = await codex("github-copilot");
    await drain();
    const free = await row(terminal);
    expect(free).toMatchObject({
      subscription_id: CODEX,
      model_id: "openai/gpt-5.3-codex",
      unit: "usd",
      cost_usd: "0.000000",
      cost_eur: "0.000000",
      units_method: "calculated",
    });
    const tariff = Number(free?.api_cost_usd);
    expect(tariff).toBeGreaterThan(0);
    expect(Number(free?.units)).toBe(tariff);
    // El de VS Code no reporta créditos: tokens × github-copilot / precio por crédito.
    const paid = await row(vscode);
    expect(paid).toMatchObject({
      subscription_id: COPILOT,
      unit: "credits",
      units_method: "calculated",
    });
    expect(Number(paid?.cost_usd)).toBeGreaterThan(0);
    expect(Number(paid?.units)).toBeCloseTo(
      Number(paid?.cost_usd) / Number(paid?.unit_price_usd),
      6,
    );

    // Quién la paga entra en la huella: cambiarlo revalora los meses abiertos (D117).
    const paidBy = (company: boolean) =>
      pool.query("UPDATE pricing.subscriptions SET paid_by_company = $1 WHERE id = $2", [
        company,
        CODEX,
      ]);
    await paidBy(true);
    await drain();
    expect(Number((await row(terminal))?.cost_usd)).toBe(tariff);
    await paidBy(false);
    await drain();
    expect(await row(terminal)).toMatchObject({ cost_usd: "0.000000" });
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
