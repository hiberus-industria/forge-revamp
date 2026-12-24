import { describe, expect, it } from "vitest";
import {
  issueGroups,
  issuesContext,
  issuesTitle,
  type WorkItemRow,
  type WorkItemsList,
} from "./issues-model.ts";
import {
  chart,
  effortText,
  measureRows,
  modelCosts,
  placement,
  sheetContext,
  type WorkUnitSheet,
} from "./work-item-model.ts";

const measured = (
  value: number | null,
  median: number | null,
  red = false,
): WorkUnitSheet["measures"]["cost"] => ({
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
  it("de dónde es, cómo está y a dónde se imputa", () => {
    expect(sheetContext(sheet())).toBe("Feature, auth, backend, entregada el miércoles\u00a016");
    expect(placement(sheet())).toEqual([
      { label: "Cliente", value: "Talleres Ebro" },
      { label: "Proyecto", value: "Portal de proveedores" },
      { label: "Tarea", value: "#4821 Migrar a OIDC" },
    ]);
    expect(placement(sheet({ placement: null }))).toEqual([{ label: "Tarea", value: "Sin tarea" }]);
  });

  it("cada medida con lo normal de su tipo; lo que no tiene, no sale", () => {
    const m = sheet().measures;
    const cost = (s: WorkUnitSheet) => measureRows(s).find((r) => r.key === "cost");
    expect(cost(sheet())).toMatchObject({ value: "31,40\u00a0€", normal: "9,80\u00a0€" });
    expect(cost(sheet({ measures: { ...m, cost: measured(31.4, null) } }))?.normal).toBeNull();
    const open = sheet({ measures: { ...m, durationDays: measured(null, 4) } });
    expect(measureRows(open).map((r) => r.key)).not.toContain("durationDays");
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
      [6, "CI en rojo"],
      [7, "2.ª revisión"],
      [7, "Merge"],
    ]);
    expect(c?.band).toEqual({ from: 0, to: 3 });
    expect(chart(sheet({ sessions: [], changeRequests: [] }))).toBeNull();
  });

  it("horas en Redmine frente a las estimadas, solo si la tarea es de esta issue (D181)", () => {
    const hours = (s: WorkUnitSheet) => measureRows(s).find((r) => r.key === "hours");
    expect(hours(sheet())).toMatchObject({
      value: "16\u00a0h\u00a000",
      normal: "12\u00a0h\u00a000 est.",
      red: false,
    });
    const none = {
      forgeMinutes: null,
      redmineHours: null,
      estimatedHours: null,
      overEstimate: false,
    };
    expect(hours(sheet({ hours: none }))).toBeUndefined();
  });

  it("los modelos, con sus esfuerzos juntos y los de menos coste en «Otros»", () => {
    const model = (modelName: string, effort: string | null, costEur: string) => ({
      modelId: modelName,
      modelName,
      effort,
      costEur,
      calls: 1,
    });
    const models = [
      model("Opus", "max", "3"),
      model("Opus", "high", "2"),
      model("Sonnet", "high", "2"),
      model("GPT", null, "1"),
      model("Kimi", "low", "1"),
      model("GLM", "low", "0.5"),
      model("Haiku", "low", "0.5"),
    ];
    expect(modelCosts(models).map((x) => [x.name, x.share])).toEqual([
      ["Opus", 0.5],
      ["Sonnet", 0.2],
      ["GPT", 0.1],
      ["Kimi", 0.1],
      ["Otros 2 modelos", 0.1],
    ]);
    expect(effortText(models)).toBe(
      "máximo 30\u00a0%, alto 40\u00a0%, bajo 20\u00a0%, sin dato 10\u00a0%",
    );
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
  lastUseAt: "2026-12-17T10:00:00Z",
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

  it("titular y contexto", () => {
    expect(issuesContext(list(items))).toBe("Diciembre");
    expect(issuesTitle(list(items))).toBe("2 issues, 1 en curso y 1 entregada");
    expect(issuesTitle(list([row()]))).toBe("Una issue, 1 en curso");
    expect(issuesTitle(list([]))).toBe("Sin issues este mes");
  });

  it("ordenar dentro de cada grupo; sin elegir, como llega", () => {
    const many = list([
      row({ id: "a", costEur: "1", timesNormal: 0.5, trace: [] }),
      row({ id: "b", costEur: "9", timesNormal: null, trace: [] }),
      row({ id: "c", costEur: "4", timesNormal: 3, trace: [] }),
    ]);
    const ids = (sort?: "cost" | "normal") =>
      issueGroups(many, "team", sort)[0]?.items.map((i) => i.id);
    expect(ids()).toEqual(["a", "b", "c"]);
    expect(ids("cost")).toEqual(["b", "c", "a"]);
    // Sin referencia de su tipo, al final.
    expect(ids("normal")).toEqual(["c", "a", "b"]);
  });

  it("en «Mías», la suma de su parte; las entregadas, aparte", () => {
    const [ongoing] = issueGroups(list(items), "mine");
    expect(ongoing?.sum).toBe("30,00\u00a0€");
    expect(issueGroups(list(items), "team")[1]?.label).toBe("Entregadas");
  });
});
