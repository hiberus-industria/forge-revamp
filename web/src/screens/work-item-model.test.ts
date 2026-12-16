import { describe, expect, it } from "vitest";
import {
  issueGroups,
  issuesContext,
  issuesLead,
  issuesTitle,
  rowMeta,
  type WorkItemRow,
  type WorkItemsList,
} from "./issues-model.ts";
import {
  chart,
  chartTitle,
  crumb,
  hoursFigure,
  type Measured,
  sheetLead,
  sheetMeta,
  type WorkUnitSheet,
} from "./work-item-model.ts";

const measured = (value: number | null, median: number | null, red = false): Measured => ({
  value,
  normal: { median, sample: median === null ? 6 : 12 },
  times: value !== null && median ? value / median : null,
  red,
});

const sheet = (over: Partial<WorkUnitSheet> = {}): WorkUnitSheet => ({
  today: "2026-12-18",
  id: "w1",
  repository: "github.com/hiberus/portal-proveedores",
  number: 142,
  title: "Migrar autenticación a OIDC",
  type: "Feature",
  labels: ["auth", "backend"],
  state: "closed",
  stateReason: "completed",
  closedAt: "2026-12-16T15:00:00Z",
  delivered: true,
  placement: {
    client: { id: "c", name: "Talleres Ebro" },
    project: { id: "p", name: "Portal de proveedores" },
    chargeCode: { id: "t", name: "Migrar a OIDC", number: "4821" },
  },
  costEur: "31.400000",
  apiCostEur: "40.000000",
  timesNormal: 3.2,
  expensive: true,
  measures: {
    cost: measured(31.4, 9.8, true),
    durationDays: measured(7, 4),
    reviewRounds: measured(2, 1),
    peakContextPct: measured(88, 55, true),
    userTurns: measured(67, 38),
    cacheRate: measured(0.89, 0.85),
    subagentShare: measured(0.18, 0.2),
    readyToMergeHours: measured(50, 24),
  },
  work: {
    calls: 770,
    sessions: 2,
    highContextSessions: 1,
    compactions: 3,
    userTurns: 67,
    effortDominant: "high",
    firstUseAt: "2026-12-09T09:00:00Z",
    lastUseAt: "2026-12-15T17:00:00Z",
  },
  outcome: {
    changeRequests: 1,
    merged: 1,
    closedUnmerged: 0,
    reviewRounds: 2,
    ciRed: true,
    reopenings: 0,
    size: { additions: 1240, deletions: 310, changedFiles: 18, commits: 11 },
  },
  hours: { forgeMinutes: 870, redmineHours: 16, estimatedHours: 12, overEstimate: false },
  milestones: {
    branchCreatedAt: "2026-12-09T08:00:00Z",
    readyAt: "2026-12-14T10:00:00Z",
    firstReviewAt: "2026-12-15T10:00:00Z",
    mergedAt: "2026-12-16T10:00:00Z",
  },
  changeRequests: [
    {
      repository: "github.com/hiberus/portal-proveedores",
      number: 318,
      title: "OIDC",
      state: "merged",
      createdAt: "2026-12-14T09:00:00Z",
      branchCreatedAt: "2026-12-09T08:00:00Z",
      readyAt: "2026-12-14T10:00:00Z",
      firstReviewAt: "2026-12-15T10:00:00Z",
      mergedAt: "2026-12-16T10:00:00Z",
      closedAt: "2026-12-16T10:00:00Z",
      additions: 1240,
      deletions: 310,
      changedFiles: 18,
      commits: 11,
      reviewRounds: 2,
      ciRed: true,
      reviewedAt: ["2026-12-15T10:00:00Z", "2026-12-15T11:00:00Z", "2026-12-16T09:00:00Z"],
      ciRedAt: "2026-12-15T12:00:00Z",
    },
  ],
  sessions: [
    {
      id: "s1",
      person: { id: "a", name: "Ana", me: true },
      toolKind: "claude_code",
      startedAt: "2026-12-09T09:00:00Z",
      endedAt: "2026-12-09T11:00:00Z",
      firstIssueAt: "2026-12-09T09:00:00Z",
      lastIssueAt: "2026-12-09T11:00:00Z",
      issueCalls: 84,
      issueCostEur: "2.600000",
      calls: 84,
      costEur: "2.600000",
      peakContextPct: 41,
      highContext: false,
      compactions: 0,
      cacheRate: 0.9,
      userTurns: 9,
    },
    {
      id: "s2",
      person: { id: null, name: null, me: false },
      toolKind: "opencode",
      startedAt: "2026-12-10T09:00:00Z",
      endedAt: "2026-12-10T12:00:00Z",
      firstIssueAt: "2026-12-10T09:00:00Z",
      lastIssueAt: "2026-12-10T12:00:00Z",
      issueCalls: 212,
      issueCostEur: "7.600000",
      calls: 212,
      costEur: "7.600000",
      peakContextPct: 88,
      highContext: true,
      compactions: 2,
      cacheRate: 0.8,
      userTurns: 14,
    },
  ],
  models: [],
  persons: [],
  note: {
    rule: "high_context",
    facts: { sessions: 2, durationMs: 0, peakPct: 88, weightPct: 44 },
  },
  ...over,
});

describe("ficha de la issue (11 § 5)", () => {
  it("miga, entradilla frente a lo normal con el hecho de su nota y metadatos", () => {
    expect(crumb(sheet())).toBe(
      "Talleres Ebro › Portal de proveedores › Redmine #4821 Migrar a OIDC",
    );
    expect(crumb(sheet({ placement: null }))).toBe("Issues");
    expect(sheetLead(sheet())).toBe(
      "31,40 € en 7 días. Una Feature normal cuesta 9,80 € y tarda 4 días. 2 sesiones por encima del 70 % de contexto, hasta el 88 %. Ahí se fue el 44 % del coste.",
    );
    expect(sheetMeta(sheet())).toEqual([
      "portal-proveedores #142",
      "Feature",
      "auth, backend",
      "Entregada el miércoles 16",
    ]);
  });

  it("sin referencia o sin tipo, lo dice y no compara", () => {
    const m = sheet().measures;
    const noReference = sheet({
      note: null,
      measures: { ...m, cost: measured(31.4, null), durationDays: measured(7, null) },
    });
    expect(sheetLead(noReference)).toBe(
      "31,40 € en 7 días. Aún no hay 10 Feature entregadas para comparar.",
    );
    expect(sheetLead(sheet({ type: null, note: null }))).toBe(
      "31,40 € en 7 días. Sin tipo, no hay con qué comparar.",
    );
    expect(
      sheetLead(
        sheet({
          note: null,
          state: "open",
          delivered: false,
          measures: { ...m, durationDays: measured(null, 4) },
        }),
      ),
    ).toBe("31,40 € hasta hoy. Una Feature normal cuesta 9,80 € y tarda 4 días.");
  });

  it("el trazo grande: un día por columna, revisiones por día, CI en rojo, merge y la banda", () => {
    const c = chart(sheet());
    expect(c?.days).toEqual([
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
      "2026-12-13",
      "2026-12-14",
      "2026-12-15",
      "2026-12-16",
    ]);
    expect(c?.bars.map((b) => [b.id, b.index, b.highContext])).toEqual([
      ["s1", 0, false],
      ["s2", 1, true],
    ]);
    expect(c?.events.map((e) => [e.index, e.label])).toEqual([
      [5, "PR lista"],
      [6, "1.ª revisión"],
      [7, "2.ª revisión"],
      [6, "CI en rojo"],
      [7, "merge"],
    ]);
    expect(c?.band).toEqual({ from: 0, to: 3 });
    expect(c ? chartTitle(c) : null).toBe("Sesiones e hitos, del 9 al 16 de diciembre");
    expect(chart(sheet({ sessions: [], changeRequests: [] }))).toBeNull();
  });

  it("horas en Redmine frente a las estimadas, solo si la tarea es de esta issue (D181)", () => {
    expect(hoursFigure(sheet().hours)).toEqual({
      value: "16 h 00",
      sub: "estimadas: 12 h 00",
      red: false,
    });
    expect(
      hoursFigure({
        forgeMinutes: null,
        redmineHours: null,
        estimatedHours: null,
        overEstimate: false,
      }),
    ).toEqual({ value: "Sin horas", sub: "Solo si la tarea es de esta issue", red: false });
  });
});

const row = (over: Partial<WorkItemRow> = {}): WorkItemRow => ({
  id: "w1",
  repository: "github.com/hiberus/forge",
  number: 56,
  title: "Diseño de la SPA",
  type: "Feature",
  projectId: null,
  state: "open",
  delivered: false,
  closedAt: null,
  costEur: "38.230000",
  myCostEur: "30.000000",
  sessions: 12,
  highContextSessions: 1,
  persons: [{ id: "a", name: "Ana", me: true }],
  trace: [],
  totalCostEur: "38.230000",
  milestones: { branchCreatedAt: null, readyAt: null, firstReviewAt: null, mergedAt: null },
  normal: { costEur: { median: 9.8, sample: 12 }, durationDays: { median: 4, sample: 12 } },
  timesNormal: 3.9,
  expensive: true,
  note: null,
  ...over,
});

const list = (items: WorkItemRow[]): WorkItemsList => ({
  from: "2026-12",
  to: "2026-12",
  today: "2026-12-18",
  calendar: { from: "2026-11-30", to: "2026-12-18" },
  inProgress: items.filter((i) => !i.delivered).length,
  delivered: items.filter((i) => i.delivered).length,
  facets: { types: [], projects: [] },
  items,
});

describe("Issues (11 § 5, D92)", () => {
  const items = [
    row(),
    row({ id: "w2", delivered: true, state: "closed", expensive: false, timesNormal: 1.2 }),
  ];

  it("titular, contexto y entradilla con la issue más cara frente a lo normal", () => {
    expect(issuesContext(list(items))).toBe("Diciembre, hasta el viernes 18");
    expect(issuesTitle(list(items), "mine")).toBe(
      "Llevas 2 issues en diciembre: una en curso y una entregada.",
    );
    expect(issuesTitle(list(items), "team")).toBe("El equipo lleva 2 issues en diciembre.");
    expect(issuesLead(items)).toBe(
      "Diseño de la SPA ya cuesta 3,9 veces lo normal de una Feature y sigue abierta.",
    );
    expect(issuesLead([items[1] as WorkItemRow])).toBeNull();
  });

  it("en «Mías», su parte; en «Todo el equipo», el coste y la persona («Otra persona»)", () => {
    const [ongoing] = issueGroups(list(items), "mine");
    expect(ongoing?.sum).toBe("30,00 € hasta hoy");
    expect(issueGroups(list(items), "team")[1]?.label).toBe("Entregadas en diciembre");
    expect(rowMeta(row(), "mine")).toBe("forge #56, Feature");
    expect(rowMeta(row({ persons: [{ id: null, name: null, me: false }] }), "team")).toBe(
      "Otra persona, forge #56, Feature",
    );
  });
});
