// Proyectos (11 § 5 y § 6, D20): IA por hora, media del área y sus dos notas, cada una con un caso
// que la dispara y otro que no.
import { describe, expect, it } from "vitest";
import {
  type AmountMode,
  comparableRange,
  monthsOf,
  type ProjectCostRow,
  type ProjectHoursRow,
  previousRange,
  projectsSummary,
} from "../../src/modules/reporting/domain/projects.ts";
import { DEFAULT_THRESHOLDS } from "../../src/modules/reporting/domain/reading-rules.ts";
import {
  type Day,
  type Decimal,
  formatDecimal,
  type Period,
  parseDecimal,
  startOfDay,
} from "../../src/shared/kernel/index.ts";

const dec = (v: string): Decimal => {
  const d = parseDecimal(v);
  if (!d) throw new Error(v);
  return d;
};
const eur = (d: Decimal | null | undefined) => (d ? formatDecimal(d, 2) : null);

const cost = (projectId: string | null, costEur: string, o: Partial<ProjectCostRow> = {}) =>
  ({
    clientId: projectId === null ? null : "c1",
    projectId,
    chargeCodeId: projectId === null ? null : "t1",
    workItemId: null,
    personId: "ana",
    toolKind: "claude_code",
    costEur: dec(costEur),
    apiCostEur: dec(costEur),
    events: 1,
    ...o,
  }) satisfies ProjectCostRow;
const hours = (projectId: string, h: string, o: Partial<ProjectHoursRow> = {}) =>
  ({
    clientId: "c1",
    projectId,
    chargeCodeId: "t1",
    hours: dec(h),
    ...o,
  }) satisfies ProjectHoursRow;

const NOV = { from: "2026-11" as Period, to: "2026-11" as Period };
const names = {
  clients: new Map([
    ["c1", "Ferroluz"],
    ["c2", "Talleres Ebro"],
  ]),
  projects: new Map([
    ["a", "Gemelo"],
    ["b", "Portal"],
  ]),
  chargeCodes: new Map([
    ["t1", { name: "Modelo", ref: "5120" }],
    ["t2", { name: "Ingesta", ref: "5121" }],
  ]),
  workItems: new Map(
    Array.from({ length: 7 }, (_, i) => [
      `w${i}`,
      { repository: "github.com/hiberus/gemelo", number: i, title: `Issue ${i}` },
    ]),
  ),
  persons: new Map([["ana", "Ana"]]),
};

const summary = (input: {
  costs: ProjectCostRow[];
  hours?: ProjectHoursRow[];
  previous?: { costs: ProjectCostRow[]; hours: ProjectHoursRow[] };
  mode?: AmountMode;
}) =>
  projectsSummary({
    mode: input.mode ?? "cost",
    costs: input.costs,
    hours: input.hours ?? [],
    days: [],
    previous: input.previous ? { range: NOV, ...input.previous } : null,
    names,
    thresholds: DEFAULT_THRESHOLDS,
  });
const projectsIn = (s: ReturnType<typeof summary>) => s.clients.flatMap((c) => c.projects);
const only = (s: ReturnType<typeof summary>) => {
  const [p] = projectsIn(s);
  if (!p) throw new Error("sin proyectos");
  return p;
};

describe("periodo anterior", () => {
  it("son los mismos meses, desplazados", () => {
    expect(previousRange({ from: "2027-01" as Period, to: "2027-01" as Period })).toEqual({
      from: "2026-12",
      to: "2026-12",
    });
    const quarter = { from: "2026-12" as Period, to: "2027-02" as Period };
    expect(monthsOf(quarter)).toEqual(["2026-12", "2027-01", "2027-02"]);
    expect(previousRange(quarter)).toEqual({ from: "2026-09", to: "2026-11" });
  });

  const months = (from: string, to = from) => ({ from: from as Period, to: to as Period });
  const december15 = startOfDay("2026-12-15" as Day);
  const december1 = startOfDay("2026-12-01" as Day);

  it("con el lanzamiento a mitad de mes, ese mes no se compara y el siguiente sí (D201)", () => {
    expect(comparableRange(months("2027-01"), december15)).toBeNull();
    expect(comparableRange(months("2027-02"), december15)).toEqual(months("2027-01"));
  });

  it("con el lanzamiento el día 1 de Madrid, ese mes se compara", () => {
    expect(comparableRange(months("2027-01"), december1)).toEqual(months("2026-12"));
    expect(comparableRange(months("2026-12"), december1)).toBeNull();
  });

  it("varios meses, solo si los anteriores son todos enteros", () => {
    expect(comparableRange(months("2027-03", "2027-05"), december15)).toBeNull();
    expect(comparableRange(months("2027-04", "2027-06"), december15)).toEqual(
      months("2027-01", "2027-03"),
    );
    expect(comparableRange(months("2027-03", "2027-05"), december1)).toEqual(
      months("2026-12", "2027-02"),
    );
  });

  it("sin fecha de lanzamiento se compara siempre", () => {
    expect(comparableRange(months("2027-01"), null)).toEqual(months("2026-12"));
  });
});

describe("IA por hora y media del área", () => {
  it("la media solo cuenta los proyectos con horas; el total, todos", () => {
    const s = summary({
      costs: [cost("a", "30"), cost("b", "10"), cost("x", "99")],
      hours: [hours("a", "10"), hours("b", "10")],
    });
    expect(eur(s.area.eurPerHour)).toBe("2.00");
    expect(eur(s.area.amountWithHoursEur)).toBe("40.00");
    expect(eur(s.area.amountEur)).toBe("139.00");
    expect(projectsIn(s).map((p) => [p.projectId, eur(p.eurPerHour)])).toEqual([
      ["a", "3.00"],
      ["b", "1.00"],
      ["x", null],
    ]);
    expect(only(s).overAverage).toBeCloseTo(0.5);
  });

  it("un proyecto con horas y sin gasto cuenta en la media", () => {
    const s = summary({ costs: [cost("a", "30")], hours: [hours("a", "10"), hours("b", "20")] });
    expect(eur(s.area.eurPerHour)).toBe("1.00");
    expect(projectsIn(s).map((p) => eur(p.eurPerHour))).toEqual(["3.00", "0.00"]);
  });

  it("en rojo solo por encima del 30 % de la media, con el valor exacto", () => {
    // Media 1 €/h: `a` a 1,30 no pasa; a 1,31, sí.
    const at = (a: string, b: string) =>
      only(
        summary({ costs: [cost("a", a), cost("b", b)], hours: [hours("a", "1"), hours("b", "1")] }),
      );
    expect(at("1.30", "0.70").high).toBe(false);
    expect(at("1.31", "0.69").high).toBe(true);
  });

  it("el gasto sin tarea no es de ningún proyecto, pero se cuenta", () => {
    const s = summary({
      costs: [cost("a", "5"), cost(null, "2.5"), cost(null, "1", { events: 3 })],
    });
    expect(eur(s.unattributed.amountEur)).toBe("3.50");
    expect(s.unattributed.events).toBe(4);
    expect(eur(s.area.amountEur)).toBe("5.00");
  });

  it("a tarifa API usa la otra cifra; un uso sin ella suma 0", () => {
    const costs = [
      cost("a", "5", { apiCostEur: dec("12") }),
      cost("a", "5", { apiCostEur: null, personId: "bea" }),
    ];
    expect(eur(only(summary({ costs })).amountEur)).toBe("10.00");
    expect(eur(only(summary({ costs, mode: "api" })).amountEur)).toBe("12.00");
  });

  it("agrupa por cliente, primero el del proyecto con más IA por hora", () => {
    const s = summary({
      costs: [cost("a", "10"), cost("b", "50", { clientId: "c2" })],
      hours: [hours("a", "10"), hours("b", "10", { clientId: "c2" })],
    });
    expect(s.clients.map((c) => [c.name, eur(c.amountEur)])).toEqual([
      ["Talleres Ebro", "50.00"],
      ["Ferroluz", "10.00"],
    ]);
  });
});

describe("P1 · variación", () => {
  const rate = (now: string, before: string) =>
    only(
      summary({
        costs: [cost("a", now)],
        hours: [hours("a", "10")],
        previous: { costs: [cost("a", before)], hours: [hours("a", "10")] },
      }),
    ).notes;

  it("salta con un cambio del 25 % o más, al alza o a la baja", () => {
    expect(rate("12.5", "10")).toEqual([
      { rule: "variation", facts: { change: 0.25, previous: NOV } },
    ]);
    expect(rate("7.5", "10")[0]).toMatchObject({ facts: { change: -0.25 } });
  });

  it("no salta con menos, ni sin horas o gasto en el periodo anterior, ni sin periodo anterior", () => {
    expect(rate("12.4", "10")).toEqual([]);
    expect(rate("12.5", "0")).toEqual([]);
    const s = summary({
      costs: [cost("a", "20")],
      hours: [hours("a", "10")],
      previous: { costs: [cost("a", "10")], hours: [] },
    });
    expect(only(s).notes).toEqual([]);
    expect(only(summary({ costs: [cost("a", "20")], hours: [hours("a", "10")] })).notes).toEqual(
      [],
    );
  });
});

describe("P2 · concentración", () => {
  const split = (t1: string, t2: string) =>
    only(summary({ costs: [cost("a", t1), cost("a", t2, { chargeCodeId: "t2" })] })).notes;

  it("salta si una tarea lleva la mitad o más, con su parte de las horas", () => {
    const s = summary({
      costs: [
        cost("a", "5"),
        cost("a", "3", { chargeCodeId: "t2" }),
        cost("a", "2", { chargeCodeId: "t3" }),
      ],
      hours: [hours("a", "3"), hours("a", "7", { chargeCodeId: "t2" })],
    });
    expect(only(s).notes).toEqual([
      {
        rule: "concentration",
        facts: {
          chargeCodeId: "t1",
          name: "Modelo",
          ref: "5120",
          amountShare: 0.5,
          hoursShare: 0.3,
        },
      },
    ]);
    expect(split("9", "1")[0]).toMatchObject({ facts: { hoursShare: null } });
  });

  it("no salta con una sola tarea con gasto ni si ninguna llega a la mitad", () => {
    expect(split("5", "0")).toEqual([]);
    const s = summary({
      costs: [
        cost("a", "4"),
        cost("a", "3", { chargeCodeId: "t2" }),
        cost("a", "3", { chargeCodeId: "t3" }),
      ],
    });
    expect(only(s).notes).toEqual([]);
  });
});

describe("detalle del proyecto", () => {
  it("lista las horas sin tarea y las cinco issues con más gasto, con sus herramientas", () => {
    const p = only(
      summary({
        costs: [
          ...Array.from({ length: 7 }, (_, i) => cost("a", `${i + 1}`, { workItemId: `w${i}` })),
          cost("a", "3", { workItemId: "w6", toolKind: "opencode" }),
        ],
        hours: [hours("a", "2"), hours("a", "1", { chargeCodeId: null })],
      }),
    );
    expect(p.tasks.map((t) => [t.name, eur(t.amountEur), eur(t.hours)])).toEqual([
      ["Modelo", "31.00", "2.00"],
      [null, "0.00", "1.00"],
    ]);
    expect(p.workItems.map((w) => w.number)).toEqual([6, 5, 4, 3, 2]);
    expect(p.workItems[0]?.tools.map((t) => [t.toolKind, eur(t.amountEur)])).toEqual([
      ["claude_code", "7.00"],
      ["opencode", "3.00"],
    ]);
  });
});
