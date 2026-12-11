import { describe, expect, it } from "vitest";
import { formatEuro, formatMonth, formatWeek, madridDate, workWeek } from "./locale.ts";

describe("formatEuro", () => {
  it("usa el formato es-ES con separador de miles", () => {
    // Intl separa la cifra del símbolo con un espacio duro (U+00A0).
    expect(formatEuro(1234.56)).toBe("1.234,56\u00a0€");
  });
});

describe("fechas en Madrid", () => {
  it("el día es el de Madrid, no el de UTC", () => {
    expect(madridDate(new Date("2026-11-30T23:30:00Z"))).toEqual({ year: 2026, month: 12, day: 1 });
  });

  it("la semana laboral va de lunes a viernes", () => {
    const week = workWeek({ year: 2026, month: 12, day: 11 });
    expect(week).toEqual({
      monday: { year: 2026, month: 12, day: 7 },
      friday: { year: 2026, month: 12, day: 11 },
    });
    expect(formatWeek(week)).toBe("Semana del 7 al 11 de diciembre");
  });

  it("un domingo pertenece a la semana que acaba", () => {
    expect(formatWeek(workWeek({ year: 2026, month: 12, day: 13 }))).toBe(
      "Semana del 7 al 11 de diciembre",
    );
  });

  it("una semana entre dos meses nombra los dos", () => {
    expect(formatWeek(workWeek({ year: 2026, month: 12, day: 30 }))).toBe(
      "Semana del 28 de diciembre al 1 de enero",
    );
  });

  it("el mes va con mayúscula y año", () => {
    expect(formatMonth({ year: 2026, month: 12, day: 11 })).toBe("Diciembre de 2026");
  });
});
