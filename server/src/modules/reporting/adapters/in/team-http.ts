import { metrics } from "@opentelemetry/api";
import { Hono } from "hono";
import { problem } from "../../../../shared/http/problem.ts";
import type { RequestVariables } from "../../../../shared/http/request-context.ts";
import {
  type Clock,
  type Decimal,
  formatDecimal,
  type Id,
  parseId,
  periodOf,
} from "../../../../shared/kernel/index.ts";
import type { PersonExists } from "../../application/ports.ts";
import type {
  GetTeamDashboard,
  NamedPerson,
  TeamDashboard,
  TypicalIssue,
} from "../../application/team.ts";
import { EUR_SCALE } from "../../domain/month-spend.ts";
import type { Normal } from "../../domain/reading-rules.ts";
import type {
  Finding,
  FindingGroup,
  Share,
  TeamTool,
  TeamType,
  Trended,
} from "../../domain/team.ts";
import { PERIOD_RANGE_HELP, parsePeriodRange } from "./period-range.ts";

type Env = {
  Variables: RequestVariables & {
    current: { person: { id: Id<"Person"> }; roles: readonly ("user" | "manager")[] };
  };
};

const views = metrics.getMeter("forge.reporting").createCounter("forge.reporting.team_views", {
  description: "Lecturas de Equipo, por hallazgo del titular y estado del periodo.",
  unit: "{view}",
});

const eur = (d: Decimal): string => formatDecimal(d, EUR_SCALE);
const iso = (d: Date | null): string | null => d?.toISOString() ?? null;
/** Sin redondear de más: la SPA redondea al presentar (11 § 1). */
const fixed = (n: number | null, digits = 4): number | null =>
  n === null ? null : Number(n.toFixed(digits));

const normalView = (n: Normal) => ({ median: fixed(n.median), sample: n.sample });
const trendedView = (t: Trended) => ({
  ...normalView(t),
  change: fixed(t.change),
  rise: t.rise,
});
const shareView = (s: Share) => ({ share: fixed(s.share), sample: s.sample, red: s.red });

const typicalView = (t: TypicalIssue | undefined) =>
  t === undefined
    ? null
    : {
        id: t.id,
        repository: t.repository,
        number: t.number,
        title: t.title,
        costEur: eur(t.costEur),
        durationDays: fixed(t.durationDays),
        reviewRounds: t.reviewRounds,
        sessions: t.sessions.map((s) => ({
          day: s.day,
          costEur: eur(s.costEur),
          highContext: s.highContext,
        })),
        milestones: {
          branchCreatedAt: iso(t.milestones.branchCreatedAt),
          readyAt: iso(t.milestones.readyAt),
          firstReviewAt: iso(t.milestones.firstReviewAt),
          mergedAt: iso(t.milestones.mergedAt),
        },
        ciRedAt: iso(t.ciRedAt),
      };

const teamView = (d: TeamDashboard) => {
  const typical = (id: string | null) => typicalView(id === null ? undefined : d.typical.get(id));
  // Solo el titular lleva los trazos de sus dos grupos: las otras dos hojas son barras.
  const group = (g: FindingGroup, headline: boolean) => ({
    issues: g.issues,
    medianCostEur: fixed(g.medianCostEur),
    reviewRounds: fixed(g.reviewRounds),
    durationDays: fixed(g.durationDays),
    typical: headline ? typical(g.typicalId) : null,
  });
  const finding = (f: Finding, i: number) => ({
    rule: f.rule,
    type: f.type,
    ratio: fixed(f.ratio),
    group: group(f.group, i === 0),
    rest: group(f.rest, i === 0),
    months: f.months.map((m) => ({ period: m.period, costEur: normalView(m.costEur) })),
  });
  const type = (t: TeamType) => ({
    type: t.type,
    delivered: t.delivered,
    reference: t.reference,
    costEur: trendedView(t.costEur),
    durationDays: trendedView(t.durationDays),
    reviewRounds: normalView(t.reviewRounds),
    ciRed: shareView(t.ciRed),
    closedUnmerged: shareView(t.closedUnmerged),
    reopened: shareView(t.reopened),
    peakContextPct: normalView(t.peakContextPct),
    highContextSessions: t.highContextSessions,
    compactions: normalView(t.compactions),
    userTurns: normalView(t.userTurns),
    subagentShare: normalView(t.subagentShare),
    cacheRate: normalView(t.cacheRate),
    mix: t.mix.map((m) => ({ ...m, share: fixed(m.share) })),
    typical: typical(t.typicalId),
  });
  const tool = (t: TeamTool) => ({
    toolKind: t.toolKind,
    issues: t.issues,
    costEur: normalView(t.costEur),
    reviewRounds: normalView(t.reviewRounds),
    ciRed: shareView(t.ciRed),
    reopened: shareView(t.reopened),
  });
  const person = (p: NamedPerson) => ({
    id: p.personId,
    name: p.name,
    delivered: p.delivered,
    reference: p.reference,
    medianCostEur: fixed(p.medianCostEur),
    durationDays: normalView(p.durationDays),
    reviewRounds: normalView(p.reviewRounds),
    highContextSessions: p.highContextSessions,
    maxEffortShare: fixed(p.maxEffortShare),
    highCost: p.highCost,
    manyHighContext: p.manyHighContext,
  });
  return {
    from: d.range.from,
    to: d.range.to,
    today: d.today,
    status: d.status,
    previous: d.previous,
    minSample: d.minSample,
    delivered: d.delivered,
    facets: d.facets,
    findings: d.findings.map(finding),
    types: d.types.map(type),
    tools: d.tools.map(tool),
    // Comparaciones entre personas, solo para managers (D92).
    persons: d.persons && { type: d.persons.type, rows: d.persons.rows.map(person) },
  };
};

const TOOL_KIND = /^[a-z0-9_]{1,40}$/;

/**
 * `GET /v1/dashboards/team?period&clientId&tool&personId` (09 § Dashboards, D91): agregado para
 * todos; `personId` y la tabla por persona, solo para managers (D92).
 */
export const teamRoutes = (deps: {
  get: GetTeamDashboard;
  personExists: PersonExists;
  clock: Clock;
}): Hono<Env> =>
  new Hono<Env>().get("/", async (c) => {
    const range = parsePeriodRange(c.req.query("period"), periodOf(deps.clock.now()));
    if (!range) return problem(c, 400, "Periodo no válido", PERIOD_RANGE_HELP);
    const rawClient = c.req.query("clientId");
    const clientId = rawClient === undefined ? null : parseId<"Client">(rawClient);
    if (rawClient !== undefined && clientId === null) {
      return problem(c, 400, "Cliente no válido", "clientId: el id del cliente (UUID).");
    }
    const toolKind = c.req.query("tool") ?? null;
    if (toolKind !== null && !TOOL_KIND.test(toolKind)) {
      return problem(c, 400, "Herramienta no válida", "tool: p. ej. claude_code");
    }
    const { person, roles } = c.var.current;
    const manager = roles.includes("manager");
    const rawPerson = c.req.query("personId");
    let personId: Id<"Person"> | null = null;
    if (rawPerson !== undefined) {
      if (!manager) {
        return problem(c, 403, "Solo para managers", "Filtrar Equipo por persona es de managers.");
      }
      personId = parseId<"Person">(rawPerson);
      if (personId === null || !(await deps.personExists(personId))) {
        return problem(c, 404, "Persona no encontrada");
      }
    }
    const result = await deps.get(
      { personId: person.id, manager },
      { range, filters: { clientId, toolKind, personId } },
    );
    views.add(1, {
      "forge.finding": result.findings[0]?.rule ?? "none",
      "forge.period_status": result.status,
    });
    return c.json(teamView(result));
  });
