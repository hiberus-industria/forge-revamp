// «Tus issues» de Tu trabajo (D165): entregada en la semana, en curso o fuera de la lista.
import { describe, expect, it } from "vitest";
import {
  classifyIssue,
  type IssueCandidate,
} from "../../src/modules/reporting/domain/week-issues.ts";
import { type Day, DECIMAL_ZERO, startOfDay } from "../../src/shared/kernel/index.ts";

const week = {
  startsAt: startOfDay("2026-12-14" as Day),
  endsAt: startOfDay("2026-12-21" as Day),
};
const launch = startOfDay("2026-12-15" as Day);

const closed = (closedAt: string, over: Partial<IssueCandidate> = {}): IssueCandidate => ({
  id: "i",
  repository: "github.com/hiberus/x",
  number: 1,
  title: "Issue",
  type: "Feature",
  state: "closed",
  stateReason: "completed",
  closedAt: new Date(closedAt),
  costEur: DECIMAL_ZERO,
  usedInWeek: true,
  ...over,
});
const open = (over: Partial<IssueCandidate> = {}): IssueCandidate => ({
  ...closed("2026-12-16T10:00:00Z"),
  state: "open",
  stateReason: null,
  closedAt: null,
  ...over,
});

describe("classifyIssue", () => {
  it("entregada: completada en la semana, desde el lanzamiento (D179)", () => {
    expect(classifyIssue(closed("2026-12-16T10:00:00Z"), week, launch)).toBe("delivered");
    // La medianoche del 15 en Madrid ya cuenta; el instante anterior, no.
    expect(classifyIssue(closed("2026-12-14T23:00:00Z"), week, launch)).toBe("delivered");
    expect(classifyIssue(closed("2026-12-14T22:59:59Z"), week, launch)).toBeNull();
  });

  it("cerrada antes del lanzamiento: ni entregada ni en curso", () => {
    expect(classifyIssue(closed("2026-12-14T10:00:00Z"), week, launch)).toBeNull();
    expect(classifyIssue(closed("2026-12-14T10:00:00Z"), week, null)).toBe("delivered");
  });

  it("cerrada sin completar: fuera", () => {
    const dropped = closed("2026-12-16T10:00:00Z", { stateReason: "not_planned" });
    expect(classifyIssue(dropped, week, launch)).toBeNull();
  });

  it("en curso: con uso en la semana y abierta al acabarla", () => {
    expect(classifyIssue(open(), week, launch)).toBe("in_progress");
    expect(classifyIssue(closed("2026-12-22T10:00:00Z"), week, launch)).toBe("in_progress");
    expect(classifyIssue(open({ usedInWeek: false }), week, launch)).toBeNull();
  });
});
