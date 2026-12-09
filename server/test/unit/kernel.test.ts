import { describe, expect, it } from "vitest";
import {
  add,
  fromDecimal,
  isUuid,
  money,
  newId,
  nextPeriod,
  parsePeriod,
  periodOf,
  previousPeriod,
  subtract,
  toDecimal,
} from "../../src/shared/kernel/index.ts";

describe("Money", () => {
  it("lee y escribe numeric(18,6) sin perder precisión", () => {
    const r = fromDecimal("1234.5", "EUR");
    expect(r.ok && toDecimal(r.value)).toBe("1234.500000");
    const neg = fromDecimal("-0.000001", "USD");
    expect(neg.ok && toDecimal(neg.value)).toBe("-0.000001");
  });

  it("rechaza más de 6 decimales y texto", () => {
    expect(fromDecimal("0.0000001", "EUR").ok).toBe(false);
    expect(fromDecimal("1,5", "EUR").ok).toBe(false);
  });

  it("suma exacta (0,1 + 0,2 = 0,3)", () => {
    const a = fromDecimal("0.1", "EUR");
    const b = fromDecimal("0.2", "EUR");
    if (!a.ok || !b.ok) throw new Error("decimal");
    expect(toDecimal(add(a.value, b.value))).toBe("0.300000");
    expect(toDecimal(subtract(a.value, b.value))).toBe("-0.100000");
  });

  it("no mezcla monedas", () => {
    expect(() => add(money(1n, "EUR"), money(1n, "USD"))).toThrow();
  });
});

describe("Period", () => {
  it("usa el mes de Madrid, no el UTC", () => {
    // 31-12 a las 23:30 UTC ya es 1 de enero en Madrid.
    expect(periodOf(new Date("2026-12-31T23:30:00Z"))).toBe("2027-01");
    expect(periodOf(new Date("2026-03-31T21:59:59Z"))).toBe("2026-03");
    expect(periodOf(new Date("2026-03-31T22:00:00Z"))).toBe("2026-04");
  });

  it("avanza y retrocede cruzando el año", () => {
    const dec = parsePeriod("2026-12");
    if (!dec) throw new Error("period");
    expect(nextPeriod(dec)).toBe("2027-01");
    expect(previousPeriod(nextPeriod(dec))).toBe("2026-12");
    expect(parsePeriod("2026-13")).toBeNull();
  });
});

describe("Ids", () => {
  it("genera uuid v7 ordenables", () => {
    const a = newId<"X">();
    const b = newId<"X">();
    expect(isUuid(a)).toBe(true);
    expect(a.charAt(14)).toBe("7");
    expect(a < b).toBe(true);
  });
});
