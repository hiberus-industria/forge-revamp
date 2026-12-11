import { describe, expect, it } from "vitest";
import {
  aliasAnswer,
  aliasNote,
  aliasOptions,
  catalogHeadline,
  formatDayWithWeekday,
  formatIsoDay,
  formatUsd,
  type ModelAlias,
  parseUnitPrice,
  type Subscription,
  subscriptionOrigin,
  subscriptionPrice,
} from "./catalog-model.ts";

const copilot: Subscription = {
  id: "s1",
  code: "copilot",
  name: "Copilot",
  unit: "credits",
  fallbackPriceProvider: "github-copilot",
  currentUnitPriceUsd: "0.01",
  unitPrices: [{ validFrom: "2026-06-01", unitPriceUsd: "0.01" }],
};

const pending: ModelAlias = {
  id: "a1",
  raw: "copilot-nes-pandia-25",
  toolKind: null,
  status: "pending",
  model: null,
  suggestion: null,
  unvaluedUses: 0,
};

describe("Catálogo", () => {
  it("el título cuenta lo que espera una decisión", () => {
    expect(catalogHeadline(0, "diciembre").title).toBe("Nada por decidir.");
    expect(catalogHeadline(1, "diciembre")).toEqual({
      title: "Una cosa espera a que decidas para valorar bien diciembre.",
      lead: "Un modelo que Forge no reconoce.",
    });
    expect(catalogHeadline(2, "diciembre").lead).toBe("2 modelos que Forge no reconoce.");
  });

  it("el efecto de un modelo por decidir cuenta sus usos sin valorar (D144)", () => {
    expect(aliasNote(pending)).toBe("Sus usos esperan para valorarse.");
    expect(aliasNote({ ...pending, unvaluedUses: 1 })).toBe("1 uso sin valorar.");
    expect(aliasNote({ ...pending, unvaluedUses: 1234 })).toBe("1.234 usos sin valorar.");
  });

  it("dólares en es-ES con el símbolo detrás", () => {
    expect(formatUsd("0.01")).toBe("0,01 $");
    expect(formatUsd("0.012")).toBe("0,012 $");
    expect(formatUsd("1234.5")).toBe("1.234,50 $");
  });

  it("acepta el precio con coma o con punto, positivo y con hasta 6 decimales", () => {
    expect(parseUnitPrice("0,012")).toBe("0.012");
    expect(parseUnitPrice(" 0.01 ")).toBe("0.01");
    expect(parseUnitPrice("0")).toBeNull();
    expect(parseUnitPrice("0,0000001")).toBeNull();
    expect(parseUnitPrice("1.234,5")).toBeNull();
    expect(parseUnitPrice("")).toBeNull();
  });

  it("fechas en español", () => {
    expect(formatIsoDay("2026-06-01")).toBe("1 de junio de 2026");
    expect(formatDayWithWeekday({ year: 2026, month: 12, day: 11 })).toBe(
      "viernes 11 de diciembre",
    );
  });

  it("precio y origen de cada suscripción", () => {
    expect(subscriptionPrice(copilot)).toBe("0,01 $ por crédito");
    expect(subscriptionOrigin(copilot)).toBe("manual, desde el 1 de junio de 2026");
    const claude: Subscription = {
      ...copilot,
      unit: "usd",
      fallbackPriceProvider: null,
      currentUnitPriceUsd: null,
      unitPrices: [],
    };
    expect(subscriptionPrice(claude)).toBe("Tarifa API del modelo");
    expect(subscriptionOrigin(claude)).toBe("models.dev, cada día");
    expect(subscriptionPrice({ ...claude, fallbackPriceProvider: "tensorx" })).toBe(
      "Lo que reporta la herramienta o la tarifa de tensorx",
    );
  });

  it("la sugerencia va la primera y explicada; sin ella, se dice", () => {
    expect(aliasOptions(pending).map((o) => o.label)).toEqual([
      "Ninguno se parece. Elige…",
      "Sin precio",
      "Otro modelo…",
    ]);
    const suggested = {
      ...pending,
      suggestion: { id: "openai/gpt-5.3-codex", displayName: "GPT-5.3 Codex" },
    };
    expect(aliasOptions(suggested)[1]).toEqual({
      value: "openai/gpt-5.3-codex",
      label: "Parece GPT-5.3 Codex",
    });
  });

  it("la respuesta en tinta cuando está decidido", () => {
    expect(aliasAnswer({ ...pending, status: "unpriced" })).toBe("Sin precio");
    expect(
      aliasAnswer({
        ...pending,
        status: "confirmed",
        model: { id: "microsoft/mai-code-2-flash", displayName: "MAI Code 2 Flash" },
      }),
    ).toBe("MAI Code 2 Flash");
  });
});
