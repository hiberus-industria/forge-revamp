import { describe, expect, it } from "vitest";
import {
  areaNote,
  averageCell,
  averageText,
  findProject,
  hoursCell,
  type ProjectSpend,
  type ProjectsDashboard,
  partOf,
  periodOptions,
  periodQuery,
  projectNote,
  projectsContext,
  projectsLead,
  projectsTitle,
  rateCell,
  reportLabel,
  strip,
  stripAmounts,
  stripText,
  taskLabel,
  toolsLine,
} from "./projects-model.ts";

describe("frente a la media", () => {
  it("con su signo; sin horas, una raya", () => {
    expect([0.673, -0.2, 0.001, null].map((n) => averageCell(n))).toEqual([
      "+67\u00a0%",
      "−20\u00a0%",
      "igual",
      "—",
    ]);
  });
});

/** Intl y los textos usan espacios duros entre cifra y unidad. */
const plain = (s: string | null) => s?.replaceAll("\u00a0", " ") ?? null;

const concentration = {
  rule: "concentration" as const,
  facts: {
    chargeCodeId: "t1",
    name: "Modelo de simulación",
    ref: "5120",
    amountShare: 0.5077,
    hoursShare: 0.3122,
  },
};
const variation = (change: number, from = "2026-11", to = from) => ({
  rule: "variation" as const,
  facts: { change, previous: { from, to } },
});

const project = (o: Partial<ProjectSpend> = {}): ProjectSpend => ({
  id: "gem",
  name: "Gemelo digital de planta",
  amountEur: "512.300000",
  hours: "205.00",
  eurPerHour: "2.499024",
  overAverage: 0.5618,
  high: true,
  days: [],
  notes: [],
  tasks: [],
  workItems: [],
  persons: null,
  ...o,
});
const portal = project({
  id: "portal",
  name: "Portal",
  amountEur: "684.200000",
  hours: "412.00",
  eurPerHour: "1.660680",
  overAverage: 0,
  high: false,
});

const dashboard = (projects: ProjectSpend[], o: Partial<ProjectsDashboard> = {}) =>
  ({
    from: "2026-12",
    to: "2026-12",
    today: "2026-12-18",
    mode: "cost",
    status: "open",
    report: null,
    withDays: true,
    area: {
      amountEur: "1196.500000",
      amountWithHoursEur: "1196.500000",
      hours: "617.00",
      eurPerHour: "1.939222",
    },
    unattributed: { amountEur: "0.000000", events: 0 },
    clients: [{ id: "c1", name: "Ferroluz", amountEur: "1196.500000", projects }],
    ...o,
  }) satisfies ProjectsDashboard;

const noHoursArea = {
  amountEur: "12.000000",
  amountWithHoursEur: "0.000000",
  hours: "0.00",
  eurPerHour: null,
};
const nothing = { ...noHoursArea, amountEur: "0.000000" };

describe("periodo", () => {
  const january = { year: 2027, month: 1, day: 12 };
  it("traduce el filtro a meses naturales, también al cambiar de año", () => {
    expect(periodQuery("month", january)).toBe("2027-01");
    expect(periodQuery("previous", january)).toBe("2026-12");
    expect(periodQuery("quarter", january)).toBe("2026-11..2027-01");
    expect(periodOptions(january).map((o) => o.label)).toEqual(["Enero", "Diciembre", "3 meses"]);
  });
  it("dice si el periodo sigue abierto", () => {
    expect(projectsContext(dashboard([]))).toBe("Diciembre, mes abierto");
    expect(projectsContext({ from: "2026-10", to: "2026-12", status: "closed" })).toBe(
      "De octubre a diciembre",
    );
  });
});

describe("ficha de un proyecto", () => {
  it("frente a la media del área, y qué parte es de su gasto", () => {
    const d = dashboard([project(), portal]);
    expect(plain(averageText(d, project()))).toMatch(
      /^Un \d+ % más que la media del área, [\d,]+ €\.$/,
    );
    expect(averageText(d, project({ overAverage: null }))).toBeNull();
    expect(plain(averageText(d, project({ overAverage: 0 })))).toMatch(/^Igual que la media/);
    expect(plain(partOf("25", "100"))).toBe("25 %");
    expect(partOf("0", "0")).toBe("—");
  });
  it("se busca por su id entre todos los clientes", () => {
    const d = dashboard([project(), portal]);
    expect(findProject(d, portal.id)?.project.name).toBe(portal.name);
    expect(findProject(d, "otro")).toBeNull();
  });
  it("un nombre largo se recorta por palabras en el titular", () => {
    const long = project({ name: "AECS - MES línea 3: integración SAP PM / OPC-UA y paradas" });
    expect(plain(projectsTitle(dashboard([long, portal])))).toMatch(
      /^AECS - MES línea 3: integración SAP PM \/ OPC-UA… usa /,
    );
  });
});

describe("titular y entradilla (11 § 5)", () => {
  it("el proyecto con más IA por hora frente a la media", () => {
    const d = dashboard([project(), portal]);
    expect(plain(projectsTitle(d))).toBe(
      "Gemelo digital de planta usa un 56 % más de IA por hora que la media.",
    );
    expect(plain(projectsLead(d))).toBe(
      "En diciembre, el área lleva 1.196,50 € de IA en 617 horas: 1,94 € por hora.",
    );
    expect(plain(projectsLead({ ...d, mode: "api", status: "closed" }))).toBe(
      "En diciembre, el área gastó 1.196,50 € a tarifa API en 617 horas: 1,94 € por hora.",
    );
  });
  it("con un solo proyecto con horas, su IA por hora", () => {
    expect(plain(projectsTitle(dashboard([project({ overAverage: 0 })])))).toBe(
      "Gemelo digital de planta usa 2,50 € de IA por hora de trabajo.",
    );
  });
  it("sin horas no compara, y avisa de los proyectos que no entran en la media", () => {
    const bare = project({ hours: "0.00", eurPerHour: null, overAverage: null, high: false });
    const d = dashboard([bare], { area: noHoursArea });
    expect(plain(projectsTitle(d))).toBe("12,00 € de IA en un proyecto, sin horas en Redmine.");
    expect(projectsLead(d)).toBeNull();
    const mixed = dashboard([portal, bare]);
    expect(projectsLead({ ...mixed, area: { ...mixed.area, amountEur: "1300.000000" } })).toContain(
      "Los proyectos sin horas no entran en la media.",
    );
  });
  it("si hay proyectos sin horas, dice qué parte entra en la media", () => {
    const d = dashboard([portal]);
    expect(areaNote(d)).toBeNull();
    expect(plain(areaNote({ area: { ...d.area, amountEur: "1300.000000" } }))).toBe(
      "La media cuenta 1.196,50 €: los proyectos con horas.",
    );
  });
  it("a partir del doble, veces y no porcentajes", () => {
    const d = dashboard([project({ overAverage: 1.32 }), portal]);
    expect(plain(projectsTitle(d))).toBe(
      "Gemelo digital de planta usa 2,3 veces la IA por hora de la media.",
    );
    expect(plain(projectNote([variation(89.46)]))).toBe("Sube a 90 veces lo de noviembre.");
  });
  it("sin gasto, distingue lo que falta por imputar", () => {
    const empty = dashboard([], { clients: [], area: nothing });
    expect(projectsTitle(empty)).toBe("Aún no hay gasto por proyecto.");
    expect(projectsTitle({ ...empty, unattributed: { amountEur: "3.000000", events: 2 } })).toBe(
      "Ningún proyecto tiene gasto: falta imputarlo.",
    );
  });
});

describe("notas (11 § 6)", () => {
  it("P1 y P2 encadenadas, sin repetir las horas; P2 sola, con ellas", () => {
    expect(plain(projectNote([variation(0.26), concentration]))).toBe(
      "Sube un 26 % desde noviembre. El 51 % es #5120 Modelo de simulación.",
    );
    expect(plain(projectNote([concentration]))).toBe(
      "El 51 % es #5120 Modelo de simulación, con el 31 % de las horas.",
    );
    expect(plain(projectNote([variation(-0.3, "2026-07", "2026-09")]))).toBe(
      "Baja un 30 % desde los 3 meses anteriores.",
    );
    expect(projectNote([])).toBeNull();
  });
});

describe("detalle", () => {
  it("tareas, herramientas e informe", () => {
    expect(taskLabel({ ref: null, name: null })).toBe("Sin tarea");
    expect(hoursCell("0.00")).toBe("—");
    expect(plain(hoursCell("1684.50"))).toBe("1.684,5 h");
    expect(rateCell(null)).toBe("sin horas");
    expect(
      plain(
        toolsLine({
          id: "w",
          repository: "github.com/hiberus/gemelo",
          number: 212,
          title: "Modelo",
          amountEur: "10.000000",
          tools: [
            { toolKind: "claude_code", amountEur: "9.100000" },
            { toolKind: "opencode", amountEur: "0.900000" },
          ],
        }),
      ),
    ).toBe("Claude Code 91 %, opencode 9 %");
    expect(reportLabel({ period: "2026-11", status: "closed" })).toBe("Informe de noviembre");
    expect(reportLabel({ period: "2026-12", status: "open" })).toBe("Borrador de diciembre");
  });
});

describe("tira del gasto", () => {
  it("un mes: una columna por día, con hoy marcado", () => {
    const s = strip({ from: "2026-12", to: "2026-12", today: "2026-12-18" });
    expect(s.starts).toHaveLength(31);
    expect(s.weekly).toBe(false);
    expect(s.labels.find((l) => l.today)).toMatchObject({ index: 17, text: "hoy" });
    const amounts = stripAmounts(s, [{ day: "2026-12-31", amountEur: "4.000000" }]);
    expect(amounts[30]).toBe(4);
  });
  it("varios meses: una columna por semana, sin perder ningún día", () => {
    const s = strip({ from: "2026-10", to: "2026-12", today: "2026-12-18" });
    expect(s.weekly).toBe(true);
    expect(s.starts).toHaveLength(14);
    expect(s.labels.map((l) => l.text)).toEqual(["oct", "nov", "dic"]);
    const days = ["2026-10-01", "2026-10-07", "2026-10-08", "2026-12-31"].map((day) => ({
      day,
      amountEur: "1.000000",
    }));
    const amounts = stripAmounts(s, days);
    expect(amounts.slice(0, 2)).toEqual([2, 1]);
    expect(amounts.reduce((a, b) => a + b, 0)).toBe(4);
  });
  it("lo dice con palabras", () => {
    expect(
      plain(
        stripText([
          { day: "2026-12-16", amountEur: "3.000000" },
          { day: "2026-12-17", amountEur: "40.100000" },
        ]),
      ),
    ).toBe("2 días con gasto; el mayor, 40,10 € el jueves 17.");
    expect(stripText([])).toBe("Sin gasto en el periodo.");
  });
});
