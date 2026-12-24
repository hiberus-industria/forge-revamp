import { Hono } from "hono";
import { problem } from "../../../../shared/http/problem.ts";
import type { RequestVariables } from "../../../../shared/http/request-context.ts";
import {
  type Clock,
  type Decimal,
  formatDecimal,
  type Id,
  type Period,
  parseId,
  parsePeriod,
  periodOf,
} from "../../../../shared/kernel/index.ts";
import type {
  GetWorkItems,
  GetWorkUnit,
  Milestones,
  UnitAnnotation,
  UnitPerson,
  WorkItemRow,
  WorkUnitSheet,
} from "../../application/work-units.ts";
import { EUR_SCALE } from "../../domain/month-spend.ts";
import type { Measured, Normal, Note } from "../../domain/reading-rules.ts";
import { MEASURES } from "../../domain/work-units.ts";

type Env = {
  Variables: RequestVariables & {
    current: { person: { id: Id<"Person"> }; roles: readonly ("user" | "manager")[] };
  };
};

const eur = (d: Decimal): string => formatDecimal(d, EUR_SCALE);
const iso = (d: Date | null): string | null => d?.toISOString() ?? null;
/** Cifras sin redondear de más: la SPA redondea al presentar (11 § 1). */
const fixed = (n: number | null, digits = 4): number | null =>
  n === null ? null : Number(n.toFixed(digits));

const viewerOf = (c: { var: Env["Variables"] }) => ({
  personId: c.var.current.person.id,
  manager: c.var.current.roles.includes("manager"),
});

export const noteView = (note: Note | null) =>
  note === null
    ? null
    : note.rule === "short_high_effort"
      ? { rule: note.rule, facts: { ...note.facts, costEur: eur(note.facts.costEur) } }
      : { rule: note.rule, facts: note.facts };

const normalView = (n: Normal) => ({ median: fixed(n.median), sample: n.sample });

const milestonesView = (m: Milestones) => ({
  branchCreatedAt: iso(m.branchCreatedAt),
  readyAt: iso(m.readyAt),
  firstReviewAt: iso(m.firstReviewAt),
  mergedAt: iso(m.mergedAt),
});

/** Lo que la unidad de trabajo añade a cada issue de Tu trabajo e Issues. */
export const annotationView = (a: UnitAnnotation) => ({
  totalCostEur: eur(a.totalCostEur),
  milestones: milestonesView(a.milestones),
  normal: {
    costEur: normalView(a.normal.costEur),
    durationDays: normalView(a.normal.durationDays),
  },
  timesNormal: fixed(a.timesNormal),
  expensive: a.expensive,
  note: noteView(a.note),
});

const personView = (p: UnitPerson) => ({ id: p.id, name: p.name, me: p.me });

const rowView = (r: WorkItemRow) => ({
  id: r.id,
  repository: r.repository,
  number: r.number,
  title: r.title,
  type: r.type,
  projectId: r.projectId,
  state: r.state,
  delivered: r.delivered,
  closedAt: iso(r.closedAt),
  lastUseAt: r.lastUseAt.toISOString(),
  costEur: eur(r.totalCostEur),
  myCostEur: r.myCostEur ? eur(r.myCostEur) : null,
  sessions: r.sessions,
  highContextSessions: r.highContextSessions,
  persons: r.persons.map(personView),
  trace: r.trace.map((t) => ({ day: t.day, costEur: eur(t.costEur), highContext: t.highContext })),
  ...annotationView(r),
});

const measuredView = (m: Measured) => ({
  value: fixed(m.value),
  normal: normalView(m.normal),
  times: fixed(m.times),
  red: m.red,
});

const sheetView = (s: WorkUnitSheet) => {
  const u = s.unit;
  return {
    today: s.today,
    id: u.workItemId,
    repository: u.repository,
    number: u.number,
    title: u.title,
    type: u.type,
    labels: s.labels,
    state: u.state,
    stateReason: u.stateReason,
    closedAt: iso(u.closedAt),
    delivered: s.delivered,
    placement: s.placement,
    costEur: eur(u.costEur),
    apiCostEur: eur(u.apiCostEur),
    timesNormal: fixed(s.timesNormal),
    expensive: s.expensive,
    measures: Object.fromEntries(MEASURES.map((k) => [k, measuredView(s.measures[k])])),
    work: {
      calls: u.calls,
      sessions: u.sessions,
      highContextSessions: u.highContextSessions,
      compactions: u.compactions,
      userTurns: u.hasInitiator ? u.userTurns : null,
      effortDominant: u.effortDominant,
      firstUseAt: iso(u.firstUseAt),
      lastUseAt: iso(u.lastUseAt),
    },
    outcome: {
      changeRequests: u.changeRequests,
      merged: u.mergedChangeRequests,
      closedUnmerged: u.closedUnmerged,
      reviewRounds: u.reviewRounds,
      ciRed: u.ciRed,
      reopenings: u.reopenings,
      size: {
        additions: u.additions,
        deletions: u.deletions,
        changedFiles: u.changedFiles,
        commits: u.commits,
      },
    },
    hours: s.hours,
    milestones: milestonesView(s.milestones),
    changeRequests: s.changeRequests.map((cr) => ({
      ...cr,
      createdAt: iso(cr.createdAt),
      branchCreatedAt: iso(cr.branchCreatedAt),
      readyAt: iso(cr.readyAt),
      firstReviewAt: iso(cr.firstReviewAt),
      mergedAt: iso(cr.mergedAt),
      closedAt: iso(cr.closedAt),
      reviewedAt: cr.reviewedAt.map((d) => d.toISOString()),
      ciRedAt: iso(cr.ciRedAt),
    })),
    sessions: s.sessions.map((x) => ({
      id: x.rootSessionId,
      person: personView(x.person),
      toolKind: x.toolKind,
      startedAt: iso(x.startedAt),
      endedAt: iso(x.endedAt),
      firstIssueAt: iso(x.firstIssueAt),
      lastIssueAt: iso(x.lastIssueAt),
      issueCalls: x.issueCalls,
      issueCostEur: eur(x.issueCostEur),
      calls: x.calls,
      costEur: eur(x.costEur),
      peakContextPct: fixed(x.peakContextPct, 2),
      highContext: x.highContext,
      compactions: x.compactions,
      cacheRate: fixed(x.cacheRate),
      userTurns: x.userTurns,
    })),
    models: s.models.map((m) => ({ ...m, costEur: eur(m.costEur) })),
    persons: s.persons.map(personView),
    note: noteView(s.note),
  };
};

/** Rango de meses `from`–`to` (09 § Periodos de los filtros); `to` por defecto = `from`. */
const parseRange = (
  rawFrom: string | undefined,
  rawTo: string | undefined,
  current: Period,
): { from: Period; to: Period } | null => {
  const from = rawFrom === undefined ? current : parsePeriod(rawFrom);
  const to = rawTo === undefined ? from : parsePeriod(rawTo);
  return from && to && from <= to ? { from, to } : null;
};

/**
 * `GET /v1/dashboards/work-items?scope&type&projectId&from&to` (09 § Unidad de trabajo). `from` y
 * `to` son meses (`YYYY-MM`); sin ellos, el mes en curso. `type=` vacío = «Sin tipo».
 */
export const workItemsDashboardRoutes = (deps: { list: GetWorkItems; clock: Clock }): Hono<Env> =>
  new Hono<Env>().get("/", async (c) => {
    const scope = c.req.query("scope") ?? "mine";
    if (scope !== "mine" && scope !== "team") {
      return problem(c, 400, "Ámbito no válido", "scope: mine o team");
    }
    const current = periodOf(deps.clock.now());
    const range = parseRange(c.req.query("from"), c.req.query("to"), current);
    if (!range) return problem(c, 400, "Periodo no válido", "from y to: AAAA-MM, from ≤ to");
    const rawProject = c.req.query("projectId");
    if (rawProject !== undefined && !parseId(rawProject)) {
      return problem(c, 400, "Proyecto no válido", "projectId: el id del proyecto (UUID).");
    }
    const result = await deps.list(viewerOf(c), {
      scope,
      type: c.req.query("type"),
      projectId: rawProject,
      ...range,
    });
    return c.json({
      from: result.from,
      to: result.to,
      today: result.today,
      calendar: result.calendar,
      inProgress: result.inProgress,
      delivered: result.delivered,
      facets: result.facets,
      items: result.items.map(rowView),
    });
  });

/** `GET /v1/work-items/{id}/unit` (09 § Unidad de trabajo): la ficha; nombres solo para managers. */
export const workItemRoutes = (unit: GetWorkUnit): Hono<Env> =>
  new Hono<Env>().get("/:id/unit", async (c) => {
    const id = parseId(c.req.param("id"));
    if (!id) return problem(c, 404, "Issue no encontrada");
    const result = await unit(viewerOf(c), id);
    if (!result.ok) return problem(c, 404, "Issue no encontrada");
    return c.json(sheetView(result.value));
  });
