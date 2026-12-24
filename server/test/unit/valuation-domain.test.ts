// Aceptación de P2.2a (dominio): las fórmulas de 06-valuation.md con `valueEvent` y `tokensCost`.
import { describe, expect, it } from "vitest";
import type { Price } from "../../src/modules/valuation/domain/tokens-cost.ts";
import { tokensCost } from "../../src/modules/valuation/domain/tokens-cost.ts";
import {
  type ModelState,
  type UsageToValue,
  type ValuationContext,
  valueEvent,
} from "../../src/modules/valuation/domain/valuation.ts";
import {
  type Day,
  divDecimal,
  formatDecimal,
  parseDecimal,
  plainDecimal,
} from "../../src/shared/kernel/index.ts";

const d = (s: string) => {
  const v = parseDecimal(s);
  if (!v) throw new Error(s);
  return v;
};

describe("Decimal", () => {
  it("lee números de JSON sin notación científica", () => {
    expect(plainDecimal(d("0.075"))).toBe("0.075");
    expect(plainDecimal(parseDecimal(1e-7) ?? d("1"))).toBe("0.0000001");
    expect(parseDecimal("1,5")).toBeNull();
    expect(parseDecimal(Number.NaN)).toBeNull();
  });

  it("redondea al más cercano y los empates lejos de cero, como Postgres", () => {
    expect(formatDecimal(d("0.0000005"), 6)).toBe("0.000001");
    expect(formatDecimal(d("0.0000004"), 6)).toBe("0.000000");
    expect(formatDecimal(d("-0.0000005"), 6)).toBe("-0.000001");
    expect(formatDecimal(d("2"), 2)).toBe("2.00");
    expect(
      divDecimal(d("1"), d("3"), 9) && plainDecimal(divDecimal(d("1"), d("3"), 9) ?? d("0")),
    ).toBe("0.333333333");
    expect(divDecimal(d("1"), d("0"), 2)).toBeNull();
  });
});

const DAY = "2026-12-09" as Day;
const COPILOT = "copilot-id";
const CLAUDE_ENT = "claude-ent-id";
const LITELLM = "litellm-id";
const CODEX = "codex-id";

const price = (id: string, p: Partial<Price> & Pick<Price, "input" | "output">): Price => ({
  id,
  cacheRead: null,
  cacheWrite: null,
  cacheWrite1h: null,
  reasoning: null,
  over200k: null,
  tiers: null,
  ...p,
});

/** Sonnet 5.5 en Anthropic: 2 $ / 10 $ por millón, lectura de caché 0,1 $, escritura 2,5 $. */
const SONNET_ANTHROPIC = price("pv-anthropic", {
  input: "2",
  output: "10",
  cacheRead: "0.1",
  cacheWrite: "2.5",
});
const SONNET_COPILOT = price("pv-copilot", {
  input: "2",
  output: "10",
  cacheRead: "0.1",
  cacheWrite: "2.5",
});
const GLM_TENSORX = price("pv-tensorx", { input: "1.75", output: "4.5", cacheRead: "0.44" });

const SONNET: ModelState = {
  kind: "resolved",
  id: "anthropic/claude-sonnet-5.5",
  apiPriceProvider: "anthropic",
  fastModeMultiplier: "2",
};
const GLM: ModelState = {
  kind: "resolved",
  id: "z-ai/glm-5.3",
  apiPriceProvider: "tensorx",
  fastModeMultiplier: "2",
};

/** 1 M de entrada y 100.000 de salida: 2 $ + 1 $ = 3 $ en Sonnet 5.5. */
const usage = (over: Partial<UsageToValue> = {}): UsageToValue => ({
  day: DAY,
  tokens: {
    input: 1_000_000,
    output: 100_000,
    cacheRead: 0,
    cacheWrite5m: 0,
    cacheWrite1h: 0,
    reasoning: 0,
  },
  reportedCostUsd: null,
  reportedCredits: null,
  speed: "standard",
  ...over,
});

const FX = { day: DAY, usdEur: "0.919118" };

const copilot = (over: Partial<ValuationContext> = {}): ValuationContext => ({
  subscription: {
    id: COPILOT,
    unit: "credits",
    fallbackPriceProvider: "github-copilot",
    paidByCompany: true,
  },
  model: SONNET,
  prices: new Map([
    ["github-copilot", SONNET_COPILOT],
    ["anthropic", SONNET_ANTHROPIC],
  ]),
  unitPriceUsd: "0.01",
  fx: FX,
  ...over,
});

const claudeEnt = (over: Partial<ValuationContext> = {}): ValuationContext => ({
  subscription: { id: CLAUDE_ENT, unit: "usd", fallbackPriceProvider: null, paidByCompany: true },
  model: SONNET,
  prices: new Map([["anthropic", SONNET_ANTHROPIC]]),
  unitPriceUsd: null,
  fx: FX,
  ...over,
});

const litellm = (over: Partial<ValuationContext> = {}): ValuationContext => ({
  subscription: { id: LITELLM, unit: "usd", fallbackPriceProvider: "tensorx", paidByCompany: true },
  model: GLM,
  prices: new Map([["tensorx", GLM_TENSORX]]),
  unitPriceUsd: null,
  fx: FX,
  ...over,
});

const valued = (u: UsageToValue, ctx: ValuationContext) => {
  const r = valueEvent(u, ctx);
  if (!r.ok) throw new Error(`pendiente: ${r.error.reason}`);
  return r.value;
};

describe("tokensCost", () => {
  const tokens = usage().tokens;

  it("Σ tokens × precio / 1e6, con las reglas de caché y razonamiento", () => {
    const cost = tokensCost(
      {
        input: 1_000_000,
        output: 1_000_000,
        cacheRead: 1_000_000,
        cacheWrite5m: 1_000_000,
        cacheWrite1h: 1_000_000,
        reasoning: 1_000_000,
      },
      price("p", { input: "2", output: "10" }),
      null,
    );
    // input 2 + output 10 + cacheRead (= input) 2 + 5m (1,25 × input) 2,5 + 1h (2 × input) 4 +
    // reasoning (= output) 10.
    expect(cost && plainDecimal(cost)).toBe("30.5");
  });

  it("fast mode multiplica todos los componentes (D57)", () => {
    const standard = tokensCost(tokens, SONNET_ANTHROPIC, null);
    const fast = tokensCost(tokens, SONNET_ANTHROPIC, "2");
    expect(standard && plainDecimal(standard)).toBe("3");
    expect(fast && plainDecimal(fast)).toBe("6");
  });

  it("al pasar el tramo de contexto, toda la llamada va al precio del tramo", () => {
    const haiku = price("haiku", {
      input: "0.1",
      output: "0.5",
      cacheRead: "0.01",
      cacheWrite: "0.125",
      tiers: [
        {
          input: 0.5,
          output: 2.5,
          cache_read: 0.05,
          cache_write: 0.625,
          tier: { type: "context", size: 100000 },
        },
      ],
    });
    const at = (input: number) =>
      plainDecimal(tokensCost({ ...tokens, input, output: 1_000_000 }, haiku, null) ?? d("-1"));
    // 100.000 no supera el tramo: 0,01 + 0,5; 100.001 sí: todo a 0,5 / 2,5.
    expect(at(100_000)).toBe("0.51");
    expect(at(100_001)).toBe("2.5500005");
  });

  it("sin tiers, context_over_200k cuando el prompt pasa de 200.000", () => {
    const over = price("o", { input: "1", output: "1", over200k: { input: 3, output: 3 } });
    const cost = (cacheRead: number) =>
      plainDecimal(
        tokensCost({ ...tokens, input: 100_000, output: 0, cacheRead }, over, null) ?? d("-1"),
      );
    expect(cost(100_000)).toBe("0.2");
    // 100.000 + 100.001 = 200.001 > 200.000: las dos partes a 3 $.
    expect(cost(100_001)).toBe("0.600003");
  });
});

describe("valueEvent", () => {
  it("Copilot con créditos reportados: coste = créditos × precio por crédito", () => {
    const v = valued(usage({ reportedCredits: "12.5" }), copilot());
    expect(v).toMatchObject({
      subscriptionId: COPILOT,
      unit: "credits",
      units: "12.5",
      costUsd: "0.125000",
      unitsMethod: "reported",
      unitPriceUsd: "0.01",
      priceVersionId: null,
      // La tarifa API sigue siendo la del proveedor del modelo.
      apiCostUsd: "3.000000",
      apiPriceVersionId: "pv-anthropic",
      fxRateDate: DAY,
    });
  });

  it("Copilot sin créditos: tokens × precio de github-copilot / precio por crédito (calculated)", () => {
    const v = valued(usage(), copilot());
    expect(v).toMatchObject({
      units: "300",
      costUsd: "3.000000",
      unitsMethod: "calculated",
      priceVersionId: "pv-copilot",
    });
  });

  it("Copilot sin precio en github-copilot: usa el proveedor de la tarifa API", () => {
    const v = valued(usage(), copilot({ prices: new Map([["anthropic", SONNET_ANTHROPIC]]) }));
    expect(v).toMatchObject({
      units: "300",
      unitsMethod: "calculated",
      priceVersionId: "pv-anthropic",
    });
    // Un precio a 0 no vale (06: «precio > 0»).
    const zero = price("zero", { input: "0", output: "0" });
    const w = valued(
      usage(),
      copilot({
        prices: new Map([
          ["github-copilot", zero],
          ["anthropic", SONNET_ANTHROPIC],
        ]),
      }),
    );
    expect(w.priceVersionId).toBe("pv-anthropic");
  });

  it("cambio de precio por crédito: cada uso con el de su fecha", () => {
    const before = valued(usage({ reportedCredits: "100" }), copilot({ unitPriceUsd: "0.01" }));
    const after = valued(usage({ reportedCredits: "100" }), copilot({ unitPriceUsd: "0.012" }));
    expect(before.costUsd).toBe("1.000000");
    expect(after.costUsd).toBe("1.200000");
    expect(after.unitPriceUsd).toBe("0.012");
  });

  it("fast mode (D57): el coste calculado y la tarifa API se duplican", () => {
    const v = valued(usage({ speed: "fast" }), claudeEnt());
    expect(v).toMatchObject({ costUsd: "6.000000", apiCostUsd: "6.000000" });
  });

  it("Claude Enterprise con coste reportado: unidades = USD reportados", () => {
    const v = valued(usage({ reportedCostUsd: "2.75" }), claudeEnt());
    expect(v).toMatchObject({
      unit: "usd",
      units: "2.75",
      costUsd: "2.750000",
      unitsMethod: "reported",
      apiCostUsd: "3.000000",
    });
  });

  it("Claude Enterprise sin coste reportado (o 0): tokens × tarifa API", () => {
    for (const reportedCostUsd of [null, "0"]) {
      const v = valued(usage({ reportedCostUsd }), claudeEnt());
      expect(v).toMatchObject({
        units: "3",
        costUsd: "3.000000",
        unitsMethod: "calculated",
        priceVersionId: "pv-anthropic",
      });
    }
  });

  it("LiteLLM con coste 0: tokens × precio de fallback_price_provider (tensorx)", () => {
    const v = valued(usage({ reportedCostUsd: "0" }), litellm());
    // 1,75 + 0,45
    expect(v).toMatchObject({
      costUsd: "2.200000",
      unitsMethod: "calculated",
      priceVersionId: "pv-tensorx",
      apiCostUsd: "2.200000",
    });
  });

  it("suscripción que paga cada persona (D213): coste 0, con sus unidades y su tarifa API", () => {
    const codex = claudeEnt({
      subscription: {
        id: CODEX,
        unit: "usd",
        fallbackPriceProvider: null,
        paidByCompany: false,
      },
    });
    expect(valued(usage(), codex)).toMatchObject({
      subscriptionId: CODEX,
      unit: "usd",
      units: "3",
      costUsd: "0.000000",
      unitsMethod: "calculated",
      apiCostUsd: "3.000000",
      apiPriceVersionId: "pv-anthropic",
    });
    expect(valued(usage({ speed: "fast" }), codex)).toMatchObject({
      costUsd: "0.000000",
      apiCostUsd: "6.000000",
    });
    // También si la herramienta reporta un coste, o si se midiera en créditos.
    expect(valued(usage({ reportedCostUsd: "2.75" }), codex)).toMatchObject({
      units: "2.75",
      costUsd: "0.000000",
    });
    const credits = copilot({
      subscription: {
        id: COPILOT,
        unit: "credits",
        fallbackPriceProvider: "github-copilot",
        paidByCompany: false,
      },
    });
    for (const u of [usage(), usage({ reportedCredits: "12.5" })]) {
      expect(valued(u, credits).costUsd).toBe("0.000000");
    }
  });

  it("modelo sin precio (D103): 0 € en usd sin coste, créditos reportados en credits; tarifa API n/d", () => {
    const unpriced = { model: { kind: "unpriced" } as const, prices: new Map() };
    expect(valued(usage(), claudeEnt(unpriced))).toMatchObject({
      units: "0",
      costUsd: "0.000000",
      unitsMethod: "unpriced",
      apiCostUsd: null,
      modelId: null,
    });
    expect(valued(usage({ reportedCredits: "3" }), copilot(unpriced))).toMatchObject({
      costUsd: "0.030000",
      unitsMethod: "reported",
      apiCostUsd: null,
    });
  });

  it("motivos de un uso sin valorar (D144)", () => {
    const reason = (u: UsageToValue, ctx: ValuationContext) => {
      const r = valueEvent(u, ctx);
      return r.ok ? null : r.error;
    };
    expect(reason(usage(), copilot({ subscription: null }))).toEqual({
      reason: "no_subscription",
      aliasId: null,
    });
    expect(reason(usage(), copilot({ fx: null }))?.reason).toBe("no_fx");
    expect(
      reason(
        usage({ reportedCredits: "1" }),
        copilot({ model: { kind: "pending", aliasId: "a1" } }),
      ),
    ).toEqual({ reason: "model_pending", aliasId: "a1" });
    expect(reason(usage({ reportedCredits: "1" }), copilot({ unitPriceUsd: null }))?.reason).toBe(
      "no_unit_price",
    );
    expect(reason(usage(), claudeEnt({ prices: new Map() }))?.reason).toBe("no_price");
  });

  it("el coste de un uso solo depende de él y de su día (D81)", () => {
    const a = valued(usage({ reportedCredits: "10" }), copilot());
    const b = valued(usage({ reportedCredits: "10" }), copilot());
    expect(a).toEqual(b);
  });
});
