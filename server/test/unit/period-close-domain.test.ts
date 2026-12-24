// Dominio del cierre de mes (D192, D194) y del informe de cliente (D49, D195), sin base de datos.
import { describe, expect, it } from "vitest";
import {
  buildClientReport,
  type ReportNames,
} from "../../src/modules/reporting/domain/client-report.ts";
import {
  adjustmentRows,
  canClose,
  canReopen,
  firstClosable,
  type SnapshotRow,
} from "../../src/modules/valuation/domain/period-close.ts";
import { formatDecimal, type Period, parseDecimal } from "../../src/shared/kernel/index.ts";

const d = (v: string) => {
  const x = parseDecimal(v);
  if (!x) throw new Error(v);
  return x;
};
const p = (v: string) => v as Period;

const row = (over: Partial<SnapshotRow> & { cost: string }): SnapshotRow => ({
  personId: "ana",
  clientId: "c1",
  projectId: "p1",
  chargeCodeId: "t1",
  workItemId: null,
  subscriptionId: "s1",
  modelId: "m1",
  toolKind: "claude_code",
  units: d(over.cost),
  costUsd: d(over.cost),
  costEur: d(over.cost),
  apiCostEur: d(over.cost),
  events: 1,
  unpricedEvents: 0,
  ...over,
});

describe("canClose (D192)", () => {
  const ctx = { current: p("2027-01"), first: p("2026-11"), closed: new Set<Period>() };

  it("solo meses terminados, desde el lanzamiento y en orden", () => {
    expect(canClose(p("2027-01"), ctx)).toEqual({ ok: false, error: { kind: "not_finished" } });
    expect(canClose(p("2026-10"), ctx)).toMatchObject({ error: { kind: "before_launch" } });
    expect(canClose(p("2026-12"), ctx)).toEqual({
      ok: false,
      error: { kind: "previous_open", previous: "2026-11" },
    });
    expect(canClose(p("2026-11"), ctx).ok).toBe(true);
    const closed = { ...ctx, closed: new Set([p("2026-11")]) };
    expect(canClose(p("2026-11"), closed)).toMatchObject({ error: { kind: "already_closed" } });
    expect(canClose(p("2026-12"), closed).ok).toBe(true);
  });

  it("sin lanzamiento, el primero es el mes con usos más antiguo; sin usos, nada", () => {
    expect(firstClosable(null, p("2026-09"))).toBe("2026-09");
    expect(firstClosable(p("2026-11"), p("2026-09"))).toBe("2026-11");
    expect(canClose(p("2026-11"), { ...ctx, first: null })).toMatchObject({
      error: { kind: "before_launch" },
    });
  });
});

describe("canReopen (D192)", () => {
  const closed = new Set([p("2026-11"), p("2026-12")]);
  it("solo el último cerrado y con motivo", () => {
    expect(canReopen(p("2026-11"), closed, "x", null)).toEqual({
      ok: false,
      error: { kind: "not_last_closed", last: "2026-12" },
    });
    expect(canReopen(p("2027-01"), closed, "x", null)).toMatchObject({
      error: { kind: "not_closed" },
    });
    expect(canReopen(p("2026-12"), closed, "  ", null)).toMatchObject({
      error: { kind: "reason_required" },
    });
    expect(canReopen(p("2026-12"), closed, " precio mal ", null)).toEqual({
      ok: true,
      value: "precio mal",
    });
  });

  it("uno anterior al mes del lanzamiento, nunca, sea o no el último (D214)", () => {
    const beforeLaunch = { ok: false, error: { kind: "before_launch" } };
    expect(canReopen(p("2026-12"), closed, "x", p("2027-01"))).toEqual(beforeLaunch);
    expect(canReopen(p("2026-11"), closed, "x", p("2027-01"))).toEqual(beforeLaunch);
    expect(canReopen(p("2026-12"), closed, "x", p("2026-12")).ok).toBe(true);
  });
});

describe("adjustmentRows (D194)", () => {
  it("vivo − snapshot − publicados, por dimensiones; lo que se anula no sale", () => {
    const snapshot = [row({ cost: "10" })];
    const published = [row({ cost: "2", events: 1 })];
    const live = [row({ cost: "15", events: 3 }), row({ cost: "4", projectId: "p2" })];
    const out = adjustmentRows(live, snapshot, published);
    expect(out.map((r) => [r.projectId, formatDecimal(r.costEur, 2), r.events])).toEqual([
      ["p1", "3.00", 1],
      ["p2", "4.00", 1],
    ]);
    expect(adjustmentRows(snapshot, snapshot, [])).toEqual([]);
  });

  it("una tarea movida de proyecto da una fila negativa y otra positiva", () => {
    const out = adjustmentRows([row({ cost: "10", projectId: "p2" })], [row({ cost: "10" })], []);
    expect(out.map((r) => [r.projectId, formatDecimal(r.costEur, 2)])).toEqual([
      ["p2", "10.00"],
      ["p1", "-10.00"],
    ]);
  });
});

describe("buildClientReport (D49, D195)", () => {
  const names: ReportNames = {
    projects: new Map([
      ["p1", "Picking"],
      ["p2", "Almacén"],
    ]),
    chargeCodes: new Map([["t1", { name: "Desarrollo", ref: "4821" }]]),
    workItems: new Map([["w1", { repository: "github.com/h/picking", number: 56, title: "CSV" }]]),
    pullRequests: new Map([
      ["w1", [{ number: 101, title: "CSV", state: "merged", repository: "r" }]],
    ]),
    models: new Map([["m1", "Claude Sonnet"]]),
  };
  const cost = (
    projectId: string,
    chargeCodeId: string | null,
    workItemId: string | null,
    c: string,
  ) => ({
    projectId,
    chargeCodeId,
    workItemId,
    modelId: "m1",
    costEur: d(c),
    apiCostEur: d(c),
    events: 1,
    unpricedEvents: 0,
  });

  it("proyectos de más a menos coste, con horas, €/h, issues y sus PRs", () => {
    const report = buildClientReport({
      costs: [
        cost("p1", "t1", "w1", "10"),
        cost("p1", "t1", null, "5"),
        cost("p2", null, null, "20"),
      ],
      hours: [{ projectId: "p1", chargeCodeId: "t1", hours: d("10") }],
      adjustments: [],
      names,
    });
    expect(report.projects.map((x) => x.name)).toEqual(["Almacén", "Picking"]);
    expect(formatDecimal(report.totals.costEur, 2)).toBe("35.00");
    expect(report.totals.eurPerHour && formatDecimal(report.totals.eurPerHour, 2)).toBe("3.50");
    const picking = report.projects[1];
    expect(picking?.tasks[0]).toMatchObject({ name: "Desarrollo", ref: "4821" });
    expect(picking?.tasks[0]?.workItems[0]).toMatchObject({
      number: 56,
      pullRequests: [{ number: 101 }],
    });
    expect(picking?.tasks[0]?.models.map((m) => formatDecimal(m.costEur, 2))).toEqual(["5.00"]);
    expect(report.projects[0]?.tasks[0]).toMatchObject({ name: "Sin tarea", eurPerHour: null });
  });
});
