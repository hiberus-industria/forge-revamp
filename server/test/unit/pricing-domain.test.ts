// Dominio de pricing (P2.1b): versiones fechadas, tipos de cambio, precio por crédito, coincidencia
// de modelos (D139) y transiciones de los alias (D140).
import { describe, expect, it } from "vitest";
import { fillFxDays, usdEurOf } from "../../src/modules/pricing/domain/fx.ts";
import {
  apiPriceProviderFor,
  type CatalogModel,
  canonicalModelId,
  decideAlias,
  type ModelAlias,
  type ModelAliasId,
  type ModelId,
  matchModel,
  normalizeModelKey,
  reevaluate,
} from "../../src/modules/pricing/domain/model.ts";
import {
  type CatalogPrice,
  newPriceVersions,
  type PriceComponents,
  type PriceVersion,
  type PriceVersionId,
  priceAt,
  priceFingerprint,
  priceKey,
} from "../../src/modules/pricing/domain/price.ts";
import {
  changeUnitPrice,
  type Subscription,
  type SubscriptionId,
  unitPriceAt,
} from "../../src/modules/pricing/domain/subscription.ts";
import { type Day, type Period, parseDay } from "../../src/shared/kernel/index.ts";

const day = (s: string): Day => {
  const d = parseDay(s);
  if (!d) throw new Error(s);
  return d;
};

const components = (input: string, output = "10"): PriceComponents => ({
  input,
  output,
  cacheRead: "0.1",
  cacheWrite: null,
  cacheWrite1h: null,
  reasoning: null,
  over200k: null,
  tiers: null,
});

const version = (validFrom: string, input: string): PriceVersion => ({
  id: `v-${validFrom}` as PriceVersionId,
  provider: "anthropic",
  modelKey: "claude-sonnet-5-5",
  validFrom: day(validFrom),
  components: components(input),
});

describe("priceAt", () => {
  const versions = [version("2026-06-01", "3"), version("2026-10-15", "2")];

  it("devuelve la versión vigente en una fecha pasada", () => {
    expect(priceAt(versions, day("2026-09-30"))?.components.input).toBe("3");
    expect(priceAt(versions, day("2026-10-15"))?.components.input).toBe("2");
    expect(priceAt(versions, day("2026-12-11"))?.components.input).toBe("2");
  });

  it("antes de la primera versión vale la primera (D137)", () => {
    expect(priceAt(versions, day("2026-01-01"))?.components.input).toBe("3");
    expect(priceAt([], day("2026-01-01"))).toBeNull();
  });
});

describe("newPriceVersions", () => {
  const price = (input: string, extra: Partial<PriceComponents> = {}): CatalogPrice => ({
    provider: "anthropic",
    modelKey: "claude-sonnet-5-5",
    components: { ...components(input), ...extra },
  });

  it("solo añade lo nuevo o lo que cambia", () => {
    const latest = new Map([
      [priceKey("anthropic", "claude-sonnet-5-5"), priceFingerprint(components("2"))],
    ]);
    expect(newPriceVersions(latest, [price("2")])).toEqual([]);
    expect(newPriceVersions(latest, [price("2.5")])).toHaveLength(1);
    expect(newPriceVersions(new Map(), [price("2")])).toHaveLength(1);
  });

  it("la huella no depende del orden de las claves de los tramos", () => {
    const a = price("2", { over200k: { input: 4, output: 20 } });
    const b = price("2", { over200k: { output: 20, input: 4 } });
    expect(priceFingerprint(a.components)).toBe(priceFingerprint(b.components));
  });
});

describe("tipos de cambio", () => {
  it("invierte el tipo del BCE con 6 decimales", () => {
    expect(usdEurOf("1.0855")).toBe("0.921234");
    expect(usdEurOf("1")).toBe("1.000000");
    expect(usdEurOf("0")).toBeNull();
    expect(usdEurOf("abc")).toBeNull();
  });

  it("rellena fines de semana y festivos con el último publicado", () => {
    const rates = fillFxDays(
      [
        { day: day("2026-12-04"), eurUsd: "1.08" },
        { day: day("2026-12-07"), eurUsd: "1.09" },
      ],
      day("2026-12-05"),
      day("2026-12-08"),
    );
    expect(rates.map((r) => [r.day, r.source])).toEqual([
      ["2026-12-05", "carried"],
      ["2026-12-06", "carried"],
      ["2026-12-07", "published"],
      ["2026-12-08", "carried"],
    ]);
    expect(rates[0]?.usdEur).toBe(usdEurOf("1.08"));
  });

  it("sin un publicado anterior no inventa el tipo", () => {
    const rates = fillFxDays(
      [{ day: day("2026-12-07"), eurUsd: "1.09" }],
      day("2026-12-05"),
      day("2026-12-07"),
    );
    expect(rates.map((r) => r.day)).toEqual(["2026-12-07"]);
  });
});

describe("precio por crédito", () => {
  const copilot: Subscription = {
    id: "s1" as SubscriptionId,
    code: "copilot",
    name: "Copilot",
    unit: "credits",
    fallbackPriceProvider: "github-copilot",
    paidByCompany: true,
  };
  const prices = [
    { subscriptionId: copilot.id, unitPriceUsd: "0.01", validFrom: day("2026-06-01") },
    { subscriptionId: copilot.id, unitPriceUsd: "0.012", validFrom: day("2026-11-01") },
  ];

  it("unitPriceAt devuelve el precio vigente en una fecha pasada", () => {
    expect(unitPriceAt(prices, day("2026-10-31"))?.unitPriceUsd).toBe("0.01");
    expect(unitPriceAt(prices, day("2026-11-01"))?.unitPriceUsd).toBe("0.012");
    expect(unitPriceAt(prices, day("2026-05-31"))).toBeNull();
  });

  it("la misma fecha sustituye el precio y se sabe cuál", () => {
    const change = changeUnitPrice(
      copilot,
      prices,
      { unitPriceUsd: "0.011", validFrom: day("2026-11-01") },
      null,
    );
    expect(change.ok && change.value.replaces?.unitPriceUsd).toBe("0.012");
  });

  it("rechaza suscripciones en USD, precios a 0 y meses cerrados", () => {
    const input = { unitPriceUsd: "0.01", validFrom: day("2026-12-01") };
    expect(changeUnitPrice({ ...copilot, unit: "usd" }, [], input, null)).toEqual({
      ok: false,
      error: { kind: "not_credits" },
    });
    expect(changeUnitPrice(copilot, [], { ...input, unitPriceUsd: "0.000" }, null)).toEqual({
      ok: false,
      error: { kind: "invalid_price" },
    });
    expect(changeUnitPrice(copilot, [], input, "2026-12" as Period)).toEqual({
      ok: false,
      error: { kind: "period_closed", period: "2026-12" },
    });
  });
});

const entry = (
  provider: string,
  modelKey: string,
  canonical: string | null,
  extra: Partial<CatalogModel> = {},
): CatalogModel => ({
  provider,
  modelKey,
  canonicalRaw: canonical ?? `${provider}/${modelKey}`,
  canonicalDeclared: canonical !== null,
  name: modelKey,
  openWeights: false,
  contextWindow: null,
  priced: true,
  ...extra,
});

describe("coincidencia de modelos (D139)", () => {
  it("normaliza fecha, prefijo de proveedor y versiones", () => {
    expect(normalizeModelKey("claude-sonnet-5-5-20261015")).toBe("claude-sonnet-5.5");
    expect(normalizeModelKey("claude-sonnet-5.5")).toBe("claude-sonnet-5.5");
    expect(normalizeModelKey("gpt-4o-mini-2024-07-18")).toBe("gpt-4o-mini");
    expect(normalizeModelKey("z-ai/GLM-5.3")).toBe("glm-5.3");
    expect(normalizeModelKey("qwen3-235b-a22b-2507")).toBe("qwen3-235b-a22b-2507");
    expect(normalizeModelKey("deepseek-r1-0528")).toBe("deepseek-r1-0528");
  });

  it("el canónico es fabricante/clave normalizada", () => {
    expect(canonicalModelId("anthropic/claude-sonnet-5-5")).toBe("anthropic/claude-sonnet-5.5");
    expect(canonicalModelId("anthropic/claude-haiku-4-5-20251001")).toBe(
      "anthropic/claude-haiku-4.5",
    );
  });

  it("claude-sonnet-5-5-20261015 → anthropic/claude-sonnet-5.5", () => {
    const sameKey = [
      entry("anthropic", "claude-sonnet-5-5", "anthropic/claude-sonnet-5-5"),
      entry("github-copilot", "claude-sonnet-5.5", "anthropic/claude-sonnet-5-5"),
    ];
    expect(matchModel("claude-sonnet-5-5-20261015", sameKey)).toEqual({
      kind: "unique",
      modelId: "anthropic/claude-sonnet-5.5",
    });
  });

  it("un revendedor sin canónico no convierte en duda lo que el resto declara", () => {
    const sameKey = [
      entry("github-copilot", "gpt-5.3-codex", "openai/gpt-5.3-codex"),
      entry("openai", "gpt-5.3-codex", null),
      entry("azure", "gpt-5.3-codex", null),
    ];
    expect(matchModel("gpt-5.3-codex", sameKey)).toEqual({
      kind: "unique",
      modelId: "openai/gpt-5.3-codex",
    });
  });

  it("varios canónicos son una duda, con la sugerencia más publicada primero", () => {
    const sameKey = [
      entry("a", "mini", "vendor-a/mini"),
      entry("b", "mini", "vendor-b/mini"),
      entry("c", "mini", "vendor-b/mini"),
    ];
    expect(matchModel("mini", sameKey)).toEqual({
      kind: "ambiguous",
      candidates: ["vendor-b/mini", "vendor-a/mini"],
    });
    expect(matchModel("copilot-nes-pandia-25", [])).toEqual({ kind: "none" });
  });

  it("tarifa API: pesos abiertos por el respaldo del canal; si no, el fabricante", () => {
    const glm = "zhipuai/glm-5.3" as ModelId;
    const entries = [
      entry("zhipuai", "glm-5.3", "zhipuai/glm-5.3", { openWeights: true }),
      entry("tensorx", "z-ai/glm-5.3", "zhipuai/glm-5.3", { openWeights: true }),
    ];
    expect(apiPriceProviderFor(glm, entries, "tensorx")).toBe("tensorx");
    expect(apiPriceProviderFor(glm, entries, null)).toBe("zhipuai");
    const sonnet = "anthropic/claude-sonnet-5.5" as ModelId;
    const sonnetEntries = [
      entry("anthropic", "claude-sonnet-5-5", "anthropic/claude-sonnet-5-5"),
      entry("github-copilot", "claude-sonnet-5.5", "anthropic/claude-sonnet-5-5"),
    ];
    expect(apiPriceProviderFor(sonnet, sonnetEntries, "github-copilot")).toBe("anthropic");
    const mai = "microsoft/mai-code-2-flash" as ModelId;
    expect(
      apiPriceProviderFor(
        mai,
        [entry("github-copilot", "mai-code-2-flash", "microsoft/mai-code-2-flash")],
        "github-copilot",
      ),
    ).toBe("github-copilot");
  });
});

describe("transiciones del alias (D140)", () => {
  const pending: ModelAlias = {
    id: "a1" as ModelAliasId,
    raw: "mini",
    toolKind: null,
    modelId: null,
    status: "pending",
  };
  const id = "vendor/mini" as ModelId;

  it("un pending pasa solo a auto cuando la coincidencia es única", () => {
    expect(reevaluate(pending, { kind: "unique", modelId: id })).toMatchObject({
      status: "auto",
      modelId: id,
    });
    expect(reevaluate(pending, { kind: "none" })).toBeNull();
  });

  it("los decididos no cambian solos", () => {
    for (const status of ["auto", "confirmed", "unpriced"] as const) {
      expect(reevaluate({ ...pending, status }, { kind: "unique", modelId: id })).toBeNull();
    }
  });

  it("un manager puede llevar cualquier alias a un modelo o a sin precio", () => {
    const auto = { ...pending, status: "auto" as const, modelId: id };
    const other = "other/mini" as ModelId;
    expect(decideAlias(auto, { status: "confirmed", modelId: other })).toMatchObject({
      status: "confirmed",
      modelId: other,
    });
    expect(decideAlias(auto, { status: "unpriced" })).toMatchObject({
      status: "unpriced",
      modelId: null,
    });
  });
});
