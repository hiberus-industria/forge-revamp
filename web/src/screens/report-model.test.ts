import { describe, expect, it } from "vitest";
import { type Client, clientLabel } from "./catalog-model.ts";
import {
  type ClientReport,
  excelFileName,
  figuresLine,
  fileNameFrom,
  hasReport,
  issuedLine,
  monthOption,
  projectModels,
  pullRequestsLine,
  type ReportProject,
  reportClients,
  reportHeadline,
  reportSummary,
  taskName,
  unpricedLine,
  workItemRef,
} from "./report-model.ts";

const T = { events: 1, unpricedEvents: 0 };
const model = (name: string, costEur: string) => ({
  ...T,
  modelId: name,
  name,
  costEur,
  apiCostEur: costEur,
});

const project: ReportProject = {
  ...T,
  projectId: "p1",
  name: "Gemelo digital de planta",
  costEur: "100.000000",
  apiCostEur: "150.000000",
  hours: "60.00",
  eurPerHour: "1.67",
  tasks: [
    {
      ...T,
      chargeCodeId: "c1",
      name: "Modelo de simulación",
      ref: "5120",
      costEur: "100.000000",
      apiCostEur: "150.000000",
      hours: "60.00",
      eurPerHour: "1.67",
      models: [model("GPT-5.2", "10.000000"), model("Otro A", "4.000000")],
      workItems: [
        {
          ...T,
          workItemId: "w1",
          repository: "gemelo-planta",
          number: 212,
          title: "Modelo térmico del horno",
          costEur: "86.000000",
          apiCostEur: "100.000000",
          pullRequests: [
            { number: 215, title: "a", state: "merged", repository: "gemelo-planta" },
            { number: 9, title: "b", state: "open", repository: "otro-repo" },
          ],
          models: [
            model("Claude Sonnet 5.5", "62.000000"),
            model("GPT-5.2", "14.000000"),
            model("Otro B", "10.000000"),
          ],
        },
      ],
    },
  ],
};

const report = (over: Partial<ClientReport> = {}): ClientReport => ({
  client: { id: "c", name: "Ferroluz" },
  period: "2026-11",
  status: "closed",
  snapshotVersion: 1,
  closedAt: "2026-12-02T09:00:00Z",
  totals: {
    ...T,
    costEur: "1318.750000",
    apiCostEur: "1780.400000",
    hours: "699.00",
    eurPerHour: "1.89",
  },
  projects: [project, { ...project, projectId: "p2" }],
  adjustments: [],
  ...over,
});

describe("informe de cliente", () => {
  it("cerrado: «Informe de …» y listo para enviar; abierto: borrador", () => {
    expect(reportHeadline(report())).toEqual({
      title: "Informe de noviembre",
      lead: "Cerrado y listo para enviar.",
    });
    expect(reportHeadline(report({ status: "open", period: "2026-12" }))).toEqual({
      title: "Borrador de diciembre",
      lead: "Las cifras pueden cambiar hasta el cierre.",
    });
  });

  it("la frase del total, con y sin horas, y los ajustes publicados", () => {
    expect(reportSummary(report())).toBe(
      "1.318,75\u00a0€ de IA en 699 horas de trabajo: 1,89\u00a0€ por hora, en 2 proyectos. A la tarifa API de los proveedores serían 1.780,40\u00a0€.",
    );
    const noHours = report({
      totals: {
        ...T,
        costEur: "10.000000",
        apiCostEur: "12.000000",
        hours: "0.00",
        eurPerHour: null,
      },
      projects: [project],
      adjustments: [
        {
          adjustsPeriod: "2026-10",
          projectId: "p1",
          projectName: "x",
          costEur: "3.120000",
          apiCostEur: "4.000000",
        },
      ],
    });
    expect(reportSummary(noHours)).toBe(
      "10,00\u00a0€ de IA en un proyecto, sin horas en Redmine. A la tarifa API de los proveedores serían 12,00\u00a0€. Además, 3,12\u00a0€ de ajustes de octubre.",
    );
  });

  it("emitido el día del cierre o borrador de hoy", () => {
    expect(issuedLine(report(), "2026-12-21")).toBe("Emitido el 2 de diciembre de 2026");
    expect(issuedLine(report({ status: "open", closedAt: null }), "2026-12-21")).toBe(
      "Borrador del 21 de diciembre de 2026",
    );
    expect(figuresLine(report({ snapshotVersion: 2 }), "2026-12-21")).toBe(
      "Cifras cerradas el 2 de diciembre de 2026, versión 2.",
    );
    expect(figuresLine(report({ status: "open" }), "2026-12-21")).toBe(
      "Cifras provisionales a 21 de diciembre de 2026.",
    );
  });

  it("modelos del proyecto: los dos primeros y «otros» si hay más de tres", () => {
    expect(projectModels(project)).toBe(
      "Claude Sonnet 5.5 (62\u00a0%), GPT-5.2 (24\u00a0%), otros (14\u00a0%)",
    );
  });

  it("tareas, issues y PR (sin importe propio, D195)", () => {
    expect(taskName({ ref: "5120", name: "Modelo de simulación" })).toBe(
      "#5120 Modelo de simulación",
    );
    expect(taskName({ ref: null, name: "Sin tarea" })).toBe("Sin tarea");
    const w = project.tasks[0]?.workItems[0];
    if (!w) throw new Error("fixture");
    expect(workItemRef(w)).toBe("gemelo-planta #212");
    expect(pullRequestsLine(w)).toBe("PR #215, otro-repo #9");
    expect(pullRequestsLine({ ...w, pullRequests: [] })).toBe("");
  });

  it("usos sin precio (D103)", () => {
    expect(unpricedLine(0)).toBe("");
    expect(unpricedLine(38)).toBe("38 usos sin precio, a 0\u00a0€");
  });

  it("un cliente archivado sale en los meses con uso o ajustes, no por sus horas (D86)", () => {
    const active: Client = {
      id: "a",
      name: "Talleres Ebro",
      internal: false,
      archived: false,
      projects: 1,
    };
    const archived: Client = { ...active, id: "z", name: "Aceros", archived: true, projects: 0 };
    const used = report();
    const totals = { ...used.totals, events: 0 };
    const hoursOnly = report({ totals, adjustments: [] });
    const nothing = report({ totals, projects: [], adjustments: [] });
    const adjusted = report({
      totals,
      projects: [],
      adjustments: [
        {
          adjustsPeriod: "2026-10",
          projectId: "p1",
          projectName: "x",
          costEur: "3.120000",
          apiCostEur: "4.000000",
        },
      ],
    });
    const all = [used, hoursOnly, nothing, adjusted];
    expect(all.map((r) => hasReport(archived, r))).toEqual([true, false, false, true]);
    expect(all.map((r) => hasReport(active, r))).toEqual([true, true, false, true]);

    const labels = (inMonth: string[], chosen?: string) =>
      reportClients([archived, active], new Set(inMonth), chosen).map(clientLabel);
    expect(labels([])).toEqual(["Talleres Ebro"]);
    expect(labels(["z"])).toEqual(["Talleres Ebro", "Aceros (archivado)"]);
    // El elegido sigue en el filtro aunque ese mes no tuviera nada.
    expect(labels([], "z")).toEqual(["Talleres Ebro", "Aceros (archivado)"]);
  });

  it("nombre del Excel y opciones de mes", () => {
    expect(excelFileName("Talleres Ebro", "2026-11")).toBe("forge-talleres-ebro-2026-11.xlsx");
    expect(fileNameFrom('attachment; filename="forge-x-2026-11.xlsx"')).toBe(
      "forge-x-2026-11.xlsx",
    );
    expect(fileNameFrom(null)).toBeNull();
    expect(monthOption("2026-12", "open", 2026)).toBe("Diciembre (abierto)");
    expect(monthOption("2026-11", "closed", 2027)).toBe("Noviembre de 2026");
  });
});
