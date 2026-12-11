// ACL de models.dev y del BCE (04 § ACL de precios) con fixtures reales recortados.
import { describe, expect, it } from "vitest";
import { ecbSource } from "../../src/integrations/ecb/client.ts";
import { translateEcb } from "../../src/integrations/ecb/translator.ts";
import { modelsDevSource } from "../../src/integrations/modelsdev/client.ts";
import { decimalOf, translateModelsDev } from "../../src/integrations/modelsdev/translator.ts";
import { readFixture } from "../support/pricing.ts";

const apiJson = () => JSON.parse(readFixture("modelsdev/__fixtures__/api.json")) as unknown;

describe("models.dev", () => {
  it("traduce modelos y precios por proveedor", () => {
    const result = translateModelsDev(apiJson());
    if (!result.ok) throw new Error(result.error.reason);
    const { models, prices } = result.value;
    const sonnet = models.find(
      (m) => m.provider === "anthropic" && m.modelKey === "claude-sonnet-5-5",
    );
    expect(sonnet).toMatchObject({
      canonicalRaw: "anthropic/claude-sonnet-5-5",
      canonicalDeclared: true,
      name: "Claude Sonnet 5.5",
      contextWindow: 1_000_000,
      priced: true,
    });
    const openai = models.find((m) => m.provider === "openai" && m.modelKey === "gpt-4o-mini");
    expect(openai).toMatchObject({ canonicalRaw: "openai/gpt-4o-mini", canonicalDeclared: false });
    const price = prices.find(
      (p) => p.provider === "anthropic" && p.modelKey === "claude-sonnet-5-5",
    );
    expect(price?.components).toMatchObject({
      input: "2",
      output: "10",
      cacheRead: "0.1",
      cacheWrite: "2.5",
      cacheWrite1h: null,
    });
    const tiered = prices.find((p) => p.provider === "openrouter");
    expect(tiered?.components.over200k).toEqual({ input: 2.5, output: 15, cache_read: 0.25 });
    expect(Array.isArray(tiered?.components.tiers)).toBe(true);
  });

  it("descarta y cuenta una entrada sin la forma esperada; campos nuevos se ignoran", () => {
    const body = {
      p: {
        models: {
          bueno: { name: "Bueno", cost: { input: 1, output: 2 }, campo_nuevo: true },
          roto: { cost: { input: "caro" } },
        },
      },
    };
    const result = translateModelsDev(body);
    expect(result.ok && result.value.skipped).toBe(1);
    expect(result.ok && result.value.models.map((m) => m.modelKey)).toEqual(["bueno"]);
  });

  it("un formato que no es el de models.dev es un error, no un catálogo vacío", () => {
    expect(translateModelsDev([1, 2]).ok).toBe(false);
    expect(translateModelsDev({ p: { models: { x: { nombre: "x" } } } }).ok).toBe(false);
  });

  it("los decimales salen sin notación científica", () => {
    expect(decimalOf(0.0000001)).toBe("0.0000001");
    expect(decimalOf(1.19516)).toBe("1.19516");
  });

  it("el cliente traduce la respuesta y da unavailable si la fuente falla", async () => {
    const body = readFixture("modelsdev/__fixtures__/api.json");
    const ok = await modelsDevSource({ fetch: async () => new Response(body) }).fetch();
    expect(ok.ok).toBe(true);
    const down = await modelsDevSource({
      fetch: async () => new Response("", { status: 503 }),
    }).fetch();
    expect(down).toEqual({
      ok: false,
      error: { kind: "unavailable", reason: "models.dev: HTTP 503" },
    });
  });
});

describe("BCE", () => {
  it("lee el USD de cada día, con comillas simples o dobles", () => {
    const daily = translateEcb(readFixture("ecb/__fixtures__/eurofxref-daily.xml"));
    expect(daily).toEqual({ ok: true, value: [{ day: "2026-12-10", eurUsd: "1.0855" }] });
    const hist = translateEcb(readFixture("ecb/__fixtures__/eurofxref-hist-90d.xml"));
    if (!hist.ok) throw new Error(hist.error.reason);
    expect(hist.value).toHaveLength(15);
    expect(hist.value[0]).toEqual({ day: "2026-11-20", eurUsd: "1.099" });
    expect(hist.value.at(-1)?.day).toBe("2026-12-10");
  });

  it("un fichero que no es del BCE es un error", () => {
    expect(translateEcb("<html></html>").ok).toBe(false);
  });

  it("el cliente pide el fichero de 90 días o el histórico", async () => {
    const urls: string[] = [];
    const xml = readFixture("ecb/__fixtures__/eurofxref-daily.xml");
    const source = ecbSource({
      fetch: async (url) => {
        urls.push(String(url));
        return new Response(xml);
      },
    });
    await source.fetch("recent");
    await source.fetch("history");
    expect(urls.map((u) => u.split("/").pop())).toEqual([
      "eurofxref-hist-90d.xml",
      "eurofxref-hist.xml",
    ]);
  });
});
