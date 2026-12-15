// Horas sugeridas (05 § Horas sugeridas, D72, F038): ventanas, corte en la medianoche de Madrid y
// reparto del total en cuartos de hora por el mayor resto.
import { describe, expect, it } from "vitest";
import {
  roundQuarters,
  suggestDay,
  type TimedUse,
} from "../../src/modules/timesheets/domain/suggested-hours.ts";
import { type Day, startOfDay } from "../../src/shared/kernel/index.ts";

const day = "2026-12-10" as Day;
const start = startOfDay(day);
const end = startOfDay("2026-12-11" as Day);
const at = (hhmm: string, d = "2026-12-10") => new Date(`${d}T${hhmm}:00+01:00`);
const use = (hhmm: string, line: string | null, d?: string): TimedUse => ({
  at: at(hhmm, d),
  line,
});
const total = (m: ReadonlyMap<string, number>) => [...m.values()].reduce((s, n) => s + n, 0);

describe("suggestDay", () => {
  it("un uso aislado son 0,25 h", () => {
    const r = suggestDay([use("10:00", "a")], start, end);
    expect(r.minutes.get("a")).toBe(15);
    expect(r.activeMinutes).toBe(15);
  });

  it("alternar entre dos tareas no suma más que el tiempo real", () => {
    // 10:00–11:00 alternando cada 5 min: una ventana de 60 + 15 = 75 min.
    const uses = Array.from({ length: 13 }, (_, i) => {
      const minutes = String(i * 5).padStart(2, "0");
      const hhmm = i === 12 ? "11:00" : `10:${minutes}`;
      return use(hhmm, i % 2 === 0 ? "a" : "b");
    });
    const r = suggestDay(uses, start, end);
    expect(r.activeMinutes).toBe(75);
    expect(total(r.minutes)).toBe(75);
    expect(r.minutes.get("a")).toBe(45);
    expect(r.minutes.get("b")).toBe(30);
  });

  it("huecos de más de 30 min abren otra ventana", () => {
    const r = suggestDay([use("10:00", "a"), use("10:31", "a")], start, end);
    expect(r.activeMinutes).toBe(30);
    expect(r.windows.get("a")).toHaveLength(2);
  });

  it("una ventana que cruza la medianoche se corta: cada día cuenta su trozo", () => {
    const uses = [use("23:50", "a"), use("00:10", null, "2026-12-11")];
    expect(suggestDay(uses, start, end).activeMinutes).toBe(10);
    const next = suggestDay(
      [use("23:50", null), use("00:10", "b", "2026-12-11")],
      end,
      startOfDay("2026-12-12" as Day),
    );
    // 00:00 → 00:25 (último uso + 15 min).
    expect(next.activeMinutes).toBe(25);
  });

  it("la cola de 15 min del último uso cuenta en su día aunque pase de las 24:00", () => {
    const r = suggestDay([use("23:55", "a")], start, end);
    expect(r.activeMinutes).toBe(15);
    expect(r.minutes.get("a")).toBe(15);
  });
});

describe("roundQuarters (mayor resto)", () => {
  it("reparte el total redondeado por el mayor resto", () => {
    const r = roundQuarters(
      new Map([
        ["a", 20],
        ["b", 10],
      ]),
      30,
    );
    expect(Object.fromEntries(r)).toEqual({ a: 15, b: 15 });
  });

  it("los empates se deshacen por clave (determinista)", () => {
    const r = roundQuarters(
      new Map([
        ["b", 20],
        ["a", 20],
        ["c", 15],
      ]),
      55,
    );
    expect(Object.fromEntries(r)).toEqual({ a: 30, b: 15, c: 15 });
  });

  it("una línea con usos tiene al menos un cuarto, aunque pase del total", () => {
    const r = roundQuarters(
      new Map([
        ["a", 40],
        ["b", 2],
        ["c", 3],
      ]),
      45,
    );
    expect(Object.fromEntries(r)).toEqual({ a: 45, b: 15, c: 15 });
  });
});
