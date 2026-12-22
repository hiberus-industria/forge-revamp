// Calendario laboral (D84, D108): el fichero de cada año cuadra con los totales de RRHH y la jornada
// de cada día sigue la prioridad festivo > jornada reducida > regla general.
import { describe, expect, it } from "vitest";
import { loadWorkCalendar, parseWorkCalendarYear } from "../../src/shared/config/work-calendar.ts";
import {
  type CloseState,
  closeCountdown,
  type Day,
  daysBetween,
  type Period,
  workCalendar,
} from "../../src/shared/kernel/index.ts";

const loaded = loadWorkCalendar();
if (!loaded.ok) throw new Error(loaded.error.issues.join("\n"));
const calendar = loaded.value;
const day = (s: string) => s as Day;

describe("WorkCalendar", () => {
  it("los ficheros del repo cuadran con los totales mensuales de RRHH", () => {
    expect(loaded.ok).toBe(true);
    expect(calendar.covers(2026)).toBe(true);
  });

  it("festivo > jornada reducida > regla general", () => {
    expect(calendar.hoursOn(day("2026-12-09"))).toBe(8.5); // miércoles
    expect(calendar.hoursOn(day("2026-12-11"))).toBe(7); // viernes
    expect(calendar.hoursOn(day("2026-12-12"))).toBe(0); // sábado
    expect(calendar.hoursOn(day("2026-12-08"))).toBe(0); // Inmaculada
    expect(calendar.hoursOn(day("2026-12-24"))).toBe(7); // Nochebuena, jueves reducido
    expect(calendar.hoursOn(day("2026-08-15"))).toBe(0); // festivo en sábado
    expect(calendar.hoursOn(day("2026-07-04"))).toBe(0); // sábado de la intensiva
    expect(calendar.isWorkingDay(day("2026-12-25"))).toBe(false);
  });

  it("aceptación de P2.4a1: el año de RRHH, sábados festivos o de intensiva y el Pilar", () => {
    const year = daysBetween(day("2026-01-01"), day("2026-12-31"));
    expect(year.reduce((sum, d) => sum + calendar.hoursOn(d), 0)).toBe(1976);
    expect(calendar.hoursOn(day("2026-08-15"))).toBe(0); // sábado festivo
    expect(calendar.hoursOn(day("2026-07-04"))).toBe(0); // sábado en intensiva
    expect(calendar.hoursOn(day("2026-10-13"))).toBe(7); // semana del Pilar
    expect(calendar.nthWorkingDay("2026-01" as Period, 2)).toBe("2026-01-05");
  });

  it("qué jornada toca cada día", () => {
    expect(calendar.kindOf(day("2026-12-08"))).toBe("holiday");
    expect(calendar.kindOf(day("2026-12-24"))).toBe("reduced");
    expect(calendar.kindOf(day("2026-12-09"))).toBe("regular");
    expect(calendar.kindOf(day("2026-12-12"))).toBe("off");
    expect(calendar.kindOf(day("2026-08-15"))).toBe("holiday");
  });

  it("n-ésimo día laborable del mes", () => {
    expect(calendar.nthWorkingDay("2026-12" as Period, 1)).toBe("2026-12-01");
    expect(calendar.nthWorkingDay("2027-01" as Period, 2)).toBe("2027-01-04");
    expect(calendar.nthWorkingDay("2026-12" as Period, 40)).toBeNull();
  });

  it("un año sin fichero usa la regla general del último, sin festivos", () => {
    expect(calendar.covers(2031)).toBe(false);
    expect(calendar.hoursOn(day("2031-01-01"))).toBe(8.5);
    expect(workCalendar([]).hoursOn(day("2026-12-11"))).toBe(7);
  });

  it("un fichero que no cuadra con RRHH no se carga", () => {
    const yaml = `year: 2026
default_hours: { mon: 8.5, tue: 8.5, wed: 8.5, thu: 8.5, fri: 7, sat: 0, sun: 0 }
reduced_hours: 7
expected_monthly_hours: { 12: 164 }
holidays: { 2026-12-08: Inmaculada }
reduced: []
`;
    const result = parseWorkCalendarYear("2026.yaml", yaml);
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.error.issues).toEqual(["2026.yaml: 2026-12 suma 181 h y RRHH dice 164 h"]);
  });
});

describe("closeCountdown (D164, D196)", () => {
  const open = { closed: new Set<Period>(), first: null };
  const at = (today: string, state: CloseState = open) =>
    closeCountdown(calendar, day(today), state);

  it("desde el día 25, días naturales hasta el 2.º laborable del mes siguiente", () => {
    expect(at("2026-11-24", { closed: new Set(["2026-10" as Period]), first: null })).toBeNull();
    expect(at("2026-11-25")).toEqual({ period: "2026-11", target: "2026-12-02", daysLeft: 7 });
    expect(at("2026-11-30")).toEqual({ period: "2026-11", target: "2026-12-02", daysLeft: 2 });
  });

  it("del día 1 a la fecha objetivo cuenta el mes anterior; el mismo día, 0", () => {
    expect(at("2026-12-01")?.daysLeft).toBe(1);
    expect(at("2026-12-02")).toEqual({ period: "2026-11", target: "2026-12-02", daysLeft: 0 });
  });

  it("pasada la fecha y con el mes abierto, «cierre pendiente» sin número hasta cerrarlo", () => {
    expect(at("2026-12-03")).toEqual({ period: "2026-11", target: "2026-12-02", daysLeft: null });
    expect(at("2026-12-20")?.daysLeft).toBeNull();
    const closed = { closed: new Set(["2026-11" as Period]), first: null };
    expect(at("2026-12-03", closed)).toBeNull();
    expect(at("2026-12-01", closed)).toBeNull();
  });

  it("un mes anterior al primero que se cierra (el del lanzamiento) no tiene cuenta atrás", () => {
    const launch = { closed: new Set<Period>(), first: "2026-12" as Period };
    expect(at("2026-12-01", launch)).toBeNull();
    expect(at("2026-12-25", launch)?.period).toBe("2026-12");
  });

  it("cruza el año: diciembre cierra el 2.º laborable de enero (sin fichero, regla general)", () => {
    expect(at("2026-12-25")).toEqual({ period: "2026-12", target: "2027-01-04", daysLeft: 10 });
    expect(at("2027-01-04")?.period).toBe("2026-12");
  });
});
