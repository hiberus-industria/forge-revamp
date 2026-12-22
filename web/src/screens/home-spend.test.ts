import { describe, expect, it } from "vitest";
import { formatEuros, roundEuros } from "../locale.ts";
import { forecastNote, type MonthSpend, spendBars, spendTitle } from "./home-spend.ts";

const day = (n: number, costEur: string, workingDay = true) => ({
  day: `2026-12-${String(n).padStart(2, "0")}`,
  costEur,
  workingDay,
  confirmed: false,
});

const spend: MonthSpend = {
  period: "2026-12",
  totalEur: "17.444445",
  forecastEur: "49.841271",
  days: [
    day(1, "15.100000"),
    day(2, "0.000000"),
    day(5, "2.344445", false),
    day(6, "0.000000", false),
    day(11, "0.000000"),
    day(12, "0.000000", false),
  ],
  subscriptions: [],
};

describe("roundEuros", () => {
  it("redondea a céntimos sobre el texto exacto, empates lejos de cero (D142)", () => {
    expect(roundEuros("0.125000")).toBe(0.13);
    expect(roundEuros("0.124999")).toBe(0.12);
    expect(roundEuros("175.943517")).toBe(175.94);
    expect(roundEuros("-0.125000")).toBe(-0.13);
    expect(roundEuros("1.005000")).toBe(1.01); // en coma flotante, 1.005 × 100 = 100.49999…
    expect(formatEuros("1234.565")).toBe("1.234,57 €");
  });
});

describe("Tu gasto del mes", () => {
  it("el título y la previsión", () => {
    expect(spendTitle(spend)).toBe("Tu gasto en diciembre");
    expect(spendTitle(spend, false)).toBe("Gasto en diciembre");
    expect(forecastNote(spend)).toBe("A este ritmo, 49,84\u00a0€ a fin de mes.");
  });

  it("sin gasto, sin previsión", () => {
    const empty = {
      ...spend,
      totalEur: "0.000000",
      forecastEur: "0.000000",
      days: [day(1, "0.000000")],
    };
    expect(forecastNote(empty)).toBeNull();
  });

  it("cada día: en tinta si está confirmado, rayado si no y nada sin gasto", () => {
    const days = [{ ...day(1, "15.100000"), confirmed: true }, ...spend.days.slice(1)];
    const bars = spendBars({ ...spend, days }, "2026-12-11");
    expect(bars.map((b) => b.fill)).toEqual(["ink", "none", "hatch", "none", "none", "none"]);
    expect(bars[0]).toMatchObject({ n: 1, height: 1, label: "1 de diciembre: 15,10\u00a0€" });
    expect(bars[2]?.height).toBeCloseTo(2.344445 / 15.1);
    expect(bars[4]).toMatchObject({ today: true, label: "11 de diciembre", height: 0 });
  });
});
