import { describe, expect, it } from "vitest";
import { formatEuros, roundEuros } from "../locale.ts";
import { forecastNote, type MonthSpend, spendCells, spendTitle } from "./home-spend.ts";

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
  it("el título lleva el total redondeado y la nota, la previsión", () => {
    expect(spendTitle(spend)).toBe("Tu gasto en diciembre, 17,44 €");
    expect(forecastNote(spend)).toBe("A este ritmo, diciembre acabará en 49,84 €.");
  });

  it("sin gasto, ni total ni previsión", () => {
    const empty = {
      ...spend,
      totalEur: "0.000000",
      forecastEur: "0.000000",
      days: [day(1, "0.000000")],
    };
    expect(spendTitle(empty)).toBe("Tu gasto en diciembre");
    expect(forecastNote(empty)).toBeNull();
  });

  it("cada día: rayado sin confirmar, raya si era laborable, discontinua si es futuro, nada si no era laborable", () => {
    const cells = spendCells(spend, "2026-12-11");
    expect(cells.map((c) => c.kind)).toEqual([
      "unconfirmed",
      "empty",
      "unconfirmed",
      "off",
      "empty",
      "future",
    ]);
    expect(cells[0]).toMatchObject({ n: 1, height: 1, label: "1 de diciembre: 15,10 €" });
    expect(cells[2]?.height).toBeCloseTo(2.344445 / 15.1);
    expect(cells[4]).toMatchObject({ isToday: true, label: "11 de diciembre", height: 0 });
  });

  it("un día de céntimos sigue viéndose", () => {
    const cells = spendCells(
      { ...spend, days: [day(1, "100.000000"), day(2, "0.010000")] },
      "2026-12-11",
    );
    expect(cells[1]?.height).toBeCloseTo(4 / 52);
  });
});
