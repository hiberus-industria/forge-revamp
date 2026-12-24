// Issues (visual-direction § Issues): el orden de la hoja. La API da las issues de más a menos coste.
import { describe, expect, it } from "vitest";
import {
  type IssueSort,
  issueGroups,
  type WorkItemRow,
  type WorkItemsList,
} from "./issues-model.ts";

const row = (id: string, over: Partial<WorkItemRow> = {}): WorkItemRow => ({
  id,
  repository: "github.com/hiberus/picking",
  number: 1,
  title: id,
  type: "Feature",
  projectId: null,
  state: over.delivered ? "closed" : "open",
  delivered: false,
  closedAt: null,
  lastUseAt: "2026-12-18T09:00:00.000Z",
  costEur: "1.000000",
  myCostEur: null,
  sessions: 1,
  highContextSessions: 0,
  persons: [],
  trace: [],
  totalCostEur: "1.000000",
  milestones: { branchCreatedAt: null, readyAt: null, firstReviewAt: null, mergedAt: null },
  normal: { costEur: { median: null, sample: 0 }, durationDays: { median: null, sample: 0 } },
  timesNormal: null,
  expensive: false,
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

const order = (items: WorkItemRow[], sort?: IssueSort) =>
  issueGroups(list(items), "team", sort).map((g) => [g.label, g.items.map((i) => i.id)]);

describe("orden de Issues", () => {
  const ongoing = [
    row("cara", { costEur: "80.000000", lastUseAt: "2026-12-04T09:00:00.000Z" }),
    row("barata", { costEur: "0.500000", lastUseAt: "2026-12-18T09:00:00.000Z" }),
  ];

  it("sin elegir, las que están en curso van por su último uso", () => {
    expect(order(ongoing)).toEqual([["En curso", ["barata", "cara"]]]);
    expect(order(ongoing, "cost")).toEqual([["En curso", ["cara", "barata"]]]);
  });

  it("las entregadas, por su fecha de entrega y no por su último uso", () => {
    const delivered = [
      row("antes", {
        delivered: true,
        closedAt: "2026-12-10T09:00:00.000Z",
        lastUseAt: "2026-12-17T09:00:00.000Z",
      }),
      row("después", {
        delivered: true,
        closedAt: "2026-12-16T09:00:00.000Z",
        lastUseAt: "2026-12-09T09:00:00.000Z",
      }),
    ];
    expect(order([...delivered, ...ongoing])).toEqual([
      ["En curso", ["barata", "cara"]],
      ["Entregadas", ["después", "antes"]],
    ]);
  });
});
