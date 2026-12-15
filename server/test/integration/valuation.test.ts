// Aceptación de P2.2a con Postgres real: el barrido `valuation.value` valora lo ingerido sin pasos
// manuales, no cambia nada al repetirlo, no mueve el coste de un uso al llegar otros, revalora al
// decidir un alias o cambiar un precio por crédito, usa el FX publicado del viernes en fin de
// semana (D141) y no pierde un uso cuya transacción confirma tarde (cursor por xid, D143).
import { randomUUID } from "node:crypto";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Hono } from "hono";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPeriodsModule } from "../../src/modules/periods/index.ts";
import type { PricingModule } from "../../src/modules/pricing/index.ts";
import { createUsageHistory } from "../../src/modules/usage/index.ts";
import { createValuationModule, type ValuationModule } from "../../src/modules/valuation/index.ts";
import { postgresAuditRecorder } from "../../src/shared/audit/postgres.ts";
import { createDatabase, type Database } from "../../src/shared/db/client.ts";
import { type Clock, type Id, newId, periodOf } from "../../src/shared/kernel/index.ts";
import { postgresSweepRecorder } from "../../src/shared/sweeps/postgres.ts";
import { testPricingModule } from "../support/pricing.ts";
import { startPostgres } from "./postgres.ts";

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

let container: StartedPostgreSqlContainer;
let pool: pg.Pool;
let db: Database;
let pricing: PricingModule;
let valuation: ValuationModule;

const now = new Date("2026-12-10T17:00:00Z");
const clock: Clock = { now: () => new Date(now) };
const person = randomUUID();
const device = randomUUID();
let session: string;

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

const insertSql = (e: EventInput, id: string) => ({
  text: `INSERT INTO usage.usage_events (id, event_id, person_id, device_id, session_id, tool_kind,
           provider_raw, model_raw, occurred_at, period, tok_input, tok_output, tok_cache_read,
           tok_cache_write_5m, tok_cache_write_1h, tok_reasoning, reported_cost_usd,
           reported_credits, speed, parser_rev, estimated, ingested_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 0, 0, 0, 0, $13, $14, $15, 1,
           false, now())`,
  values: [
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
});

const insertEvent = async (e: EventInput, client: pg.Pool | pg.PoolClient = pool) => {
  const id = newId<"UsageEvent">();
  await client.query(insertSql(e, id));
  return id;
};

/** Los usos del test por nombre (los crea el primer caso). */
const ids = {} as Record<
  "copilotReported" | "copilotEarly" | "claudeSaturday" | "litellm" | "mystery" | "unmapped",
  Id<"UsageEvent">
>;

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

beforeAll(async () => {
  ({ container, pool } = await startPostgres());
  db = createDatabase(pool);
  const audit = postgresAuditRecorder(db, clock);
  const sweeps = postgresSweepRecorder(db, clock);
  const usage = createUsageHistory(db);
  pricing = testPricingModule({
    db,
    audit,
    clock,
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
  session = randomUUID();
  await pool.query(
    `INSERT INTO usage.sessions (id, device_id, tool_kind, external_id, started_at, last_event_at)
     VALUES ($1, $2, 'claude_code', 's1', now(), now())`,
    [session, device],
  );
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await container?.stop();
});

describe("barrido valuation.value", () => {
  it("valora lo ingerido antes de desplegar, sin pasos manuales", async () => {
    ids.copilotReported = await insertEvent({
      tool: "copilot_cli",
      provider: "github-copilot",
      model: "claude-sonnet-5.5",
      at: "2026-12-09T10:00:00Z",
      credits: "12.5",
    });
    ids.copilotEarly = await insertEvent({
      tool: "copilot_cli",
      provider: "github-copilot",
      model: "claude-sonnet-5.5",
      at: "2026-12-07T10:00:00Z",
      credits: "100",
    });
    // Sábado 5 de diciembre: el BCE no publica; vale el del viernes 4 (D141).
    ids.claudeSaturday = await insertEvent({
      tool: "claude_code",
      provider: "anthropic",
      model: "claude-sonnet-5-5-20261015",
      at: "2026-12-05T11:00:00Z",
    });
    ids.litellm = await insertEvent({
      tool: "opencode",
      provider: "litellm",
      model: "glm-5.3",
      at: "2026-12-09T12:00:00Z",
      costUsd: "0",
    });
    ids.mystery = await insertEvent({
      tool: "copilot_cli",
      provider: "github-copilot",
      model: "mystery-model-9",
      at: "2026-12-09T12:00:00Z",
      credits: "1",
    });
    ids.unmapped = await insertEvent({
      tool: "kiro",
      provider: "aws",
      model: "claude-sonnet-5.5",
      at: "2026-12-09T12:00:00Z",
    });

    const r = await valuation.sweep();
    expect(r.changed).toBe(6);
    expect(r.written).toBe(4);
    expect(r.pending).toEqual({ model_pending: 1, no_subscription: 1 });

    expect(await row(ids.copilotReported)).toMatchObject({
      subscription_id: COPILOT,
      model_id: "anthropic/claude-sonnet-5.5",
      units: "12.5",
      cost_usd: "0.125000",
      units_method: "reported",
      unit_price_usd: "0.010000",
      fx_rate_date: "2026-12-09",
      version: 1,
    });
    const saturday = await row(ids.claudeSaturday);
    expect(saturday).toMatchObject({
      model_id: "anthropic/claude-sonnet-5.5",
      cost_usd: "3.000000",
      units_method: "calculated",
      fx_rate_date: "2026-12-04",
      // 1 / 1,0801 con 6 decimales; 3 $ × 0,925840.
      usd_eur: "0.925840",
      cost_eur: "2.777520",
    });
    expect(await row(ids.litellm)).toMatchObject({
      model_id: "zhipuai/glm-5.3",
      cost_usd: "2.200000",
      units_method: "calculated",
    });
    expect(await pendingOf(ids.mystery)).toMatchObject({ reason: "model_pending" });
    expect(await pendingOf(ids.unmapped)).toMatchObject({ reason: "no_subscription" });
    expect([...(await valuation.countByAlias()).values()]).toEqual([1]);
  });

  it("repetir el barrido no cambia nada", async () => {
    const r = await valuation.sweep();
    expect(r).toMatchObject({ changed: 0, written: 0, revalued: 0, retried: 2 });
    expect((await row(ids.copilotReported))?.version).toBe(1);
  });

  it("el coste de un uso no cambia al llegar otros del mismo mes", async () => {
    await insertEvent({
      tool: "copilot_cli",
      provider: "github-copilot",
      model: "claude-sonnet-5.5",
      at: "2026-12-09T15:00:00Z",
      credits: "5000",
    });
    const r = await valuation.sweep();
    expect(r).toMatchObject({ changed: 1, written: 1 });
    expect(await row(ids.copilotReported)).toMatchObject({ cost_usd: "0.125000", version: 1 });
  });

  it("decidir un alias valora sus usos pendientes y lo quita de Catálogo", async () => {
    const before = (await (await catalog().request("/?status=pending")).json()) as {
      items: { id: string; raw: string; unvaluedUses: number }[];
    };
    const mystery = before.items.find((a) => a.raw === "mystery-model-9");
    expect(mystery?.unvaluedUses).toBe(1);
    const res = await catalog().request(`/${mystery?.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "unpriced" }),
      headers: { "content-type": "application/json" },
    });
    expect(res.status).toBe(200);
    const r = await valuation.sweep();
    expect(r.written).toBe(1);
    expect(await row(ids.mystery)).toMatchObject({
      units: "1",
      cost_usd: "0.010000",
      units_method: "reported",
      api_cost_usd: null,
      model_id: null,
    });
    expect(await pendingOf(ids.mystery)).toBeUndefined();
    expect((await valuation.countByAlias()).size).toBe(0);
  });

  it("cambiar el precio por crédito revalora los usos desde su fecha, cada uno con el de su día", async () => {
    await pool.query(
      `INSERT INTO pricing.subscription_unit_prices (subscription_id, unit_price_usd, valid_from)
       VALUES ($1, 0.02, '2026-12-08')`,
      [COPILOT],
    );
    const r = await valuation.sweep();
    expect(r.revalued).toBeGreaterThan(0);
    expect(await row(ids.copilotReported)).toMatchObject({
      cost_usd: "0.250000",
      unit_price_usd: "0.020000",
      version: 2,
    });
    // El 7 de diciembre, antes del cambio: sigue a 0,01 $ y sin versión nueva.
    expect(await row(ids.copilotEarly)).toMatchObject({ cost_usd: "1.000000", version: 1 });
  });

  it("no pierde un uso cuya transacción confirma después de otra más nueva (D143)", async () => {
    const slow = await pool.connect();
    await slow.query("BEGIN");
    const late = await insertEvent(
      {
        tool: "claude_code",
        provider: "anthropic",
        model: "claude-sonnet-5.5",
        at: "2026-12-10T09:00:00Z",
      },
      slow,
    );
    // Otra ingesta confirma mientras la primera sigue abierta: su xid es mayor.
    const fast = await insertEvent({
      tool: "claude_code",
      provider: "anthropic",
      model: "claude-sonnet-5.5",
      at: "2026-12-10T09:05:00Z",
    });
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
    await pool.query(
      `UPDATE usage.usage_events SET tok_input = 2000000, parser_rev = 2,
         measures_replaced_at = now(), change_xid = pg_current_xact_id() WHERE id = $1`,
      [ids.claudeSaturday],
    );
    const r = await valuation.sweep();
    expect(r).toMatchObject({ changed: 1, written: 1 });
    expect(await row(ids.claudeSaturday)).toMatchObject({ cost_usd: "5.000000", version: 2 });
  });

  it.each([
    { tool: "codex" },
    { tool: "opencode", costUsd: "0" },
    { tool: "opencode", costUsd: "0.12" },
  ])("ChatGPT en $tool con coste reportado $costUsd se imputa a tarifa API", async (source) => {
    const id = await insertEvent({
      ...source,
      provider: "openai",
      model: "gpt-5.3-codex",
      at: "2026-12-09T12:00:00Z",
    });
    await valuation.sweep();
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
    // Un snapshot de antes de las 16:00 deja hoy arrastrado; luego lo sustituirá el publicado.
    await pool.query(
      `INSERT INTO pricing.fx_rates (date, usd_eur, source) VALUES ('2026-12-11', 0.5, 'carried')`,
    );
    const today = await insertEvent({
      tool: "claude_code",
      provider: "anthropic",
      model: "claude-sonnet-5.5",
      at: "2026-12-11T08:00:00Z",
    });
    await valuation.sweep();
    expect(await row(today)).toMatchObject({ fx_rate_date: "2026-12-10", usd_eur: "0.921234" });
  });
});
