// Aceptación de P2.2b (dominio): «Tu gasto del mes» (D82) suma exacto, redondea al presentar (D142)
// y prevé de forma lineal sobre los laborables (decidido con el usuario en P2.2b).
import { describe, expect, it } from "vitest";
import {
  type DailyCost,
  linearForecast,
  mondayOf,
  monthOfWeek,
  monthSpend,
} from "../../src/modules/reporting/domain/month-spend.ts";
import { loadWorkCalendar } from "../../src/shared/config/work-calendar.ts";
import {
  type Day,
  formatDecimal,
  type Period,
  parseDecimal,
} from "../../src/shared/kernel/index.ts";

const loaded = loadWorkCalendar();
if (!loaded.ok) throw new Error(loaded.error.issues.join("\n"));
const calendar = loaded.value;
const DEC = "2026-12" as Period;

const d = (s: string) => {
  const v = parseDecimal(s);
  if (!v) throw new Error(s);
  return v;
};
const cost = (day: string, sub: "copilot" | "claude", eur: string): DailyCost => ({
  day: day as Day,
  subscriptionId: sub,
  subscriptionName: sub === "copilot" ? "Copilot" : "Claude Enterprise",
  costEur: d(eur),
});
const cents = (x: Parameters<typeof formatDecimal>[0] | null) => (x ? formatDecimal(x, 2) : null);

describe("mes de la hoja", () => {
  it("la semana actual da el mes de hoy; otra semana, el de su domingo", () => {
    // Semana del 28 de diciembre al 3 de enero.
    expect(monthOfWeek("2026-12-28" as Day, "2026-12-30" as Day)).toBe("2026-12");
    expect(monthOfWeek("2026-12-28" as Day, "2027-01-02" as Day)).toBe("2027-01");
    expect(monthOfWeek("2026-12-28" as Day, "2027-01-12" as Day)).toBe("2027-01");
    expect(monthOfWeek("2026-11-30" as Day, "2026-12-11" as Day)).toBe("2026-12");
    expect(monthOfWeek("2026-11-23" as Day, "2026-12-11" as Day)).toBe("2026-11");
    expect(mondayOf("2026-12-13" as Day)).toBe("2026-12-07");
    expect(mondayOf("2026-12-07" as Day)).toBe("2026-12-07");
  });
});

describe("monthSpend", () => {
  const costs = [
    cost("2026-12-01", "claude", "10.000004"),
    cost("2026-12-01", "copilot", "0.333333"),
    cost("2026-12-05", "claude", "2.000003"), // sábado
    cost("2026-12-10", "copilot", "1.111111"),
    cost("2026-11-30", "claude", "99"), // otro mes: no cuenta
  ];
  const spend = monthSpend({ period: DEC, today: "2026-12-11" as Day, costs, calendar });

  it("una fila por día del mes, con su gasto y si es laborable; nada confirmado hasta P2.4a1", () => {
    expect(spend.days).toHaveLength(31);
    expect(spend.days[0]).toMatchObject({ day: "2026-12-01", workingDay: true, confirmed: false });
    expect(formatDecimal(spend.days[0]?.costEur ?? d("0"), 6)).toBe("10.333337");
    expect(spend.days[4]?.workingDay).toBe(false); // sábado 5
    expect(spend.days[7]?.workingDay).toBe(false); // Inmaculada
    expect(spend.days.every((x) => !x.confirmed)).toBe(true);
  });

  it("el total es la suma exacta y se redondea al presentar (D142)", () => {
    expect(formatDecimal(spend.totalEur, 6)).toBe("13.444451");
    expect(cents(spend.totalEur)).toBe("13.44");
  });

  it("por suscripción, de más a menos", () => {
    expect(spend.subscriptions.map((s) => [s.name, formatDecimal(s.costEur, 6)])).toEqual([
      ["Claude Enterprise", "12.000007"],
      ["Copilot", "1.444444"],
    ]);
  });

  it("previsión lineal sobre los laborables, hoy incluido", () => {
    // Diciembre de 2026: 20 laborables; hasta el viernes 11, 7 (el 7 y el 8 son festivos).
    const working = spend.days.filter((x) => x.workingDay).length;
    expect(working).toBe(20);
    expect(formatDecimal(spend.forecastEur ?? d("0"), 6)).toBe("38.412717"); // 13,444451 × 20 / 7
  });

  it("sin previsión fuera del mes de hoy ni antes de su primer laborable", () => {
    expect(linearForecast(d("50"), "2026-11" as Period, "2026-12-11" as Day, calendar)).toBeNull();
    // Noviembre de 2026 empieza en domingo y el lunes 2 es festivo.
    expect(linearForecast(d("5"), "2026-11" as Period, "2026-11-02" as Day, calendar)).toBeNull();
    // El martes 3, 1 de 20 laborables: 5 × 20.
    expect(cents(linearForecast(d("5"), "2026-11" as Period, "2026-11-03" as Day, calendar))).toBe(
      "100.00",
    );
  });

  it("un mes sin usos: todo a cero, previsión cero", () => {
    const empty = monthSpend({ period: DEC, today: "2026-12-11" as Day, costs: [], calendar });
    expect(cents(empty.totalEur)).toBe("0.00");
    expect(empty.subscriptions).toEqual([]);
    expect(cents(empty.forecastEur)).toBe("0.00");
  });
});
