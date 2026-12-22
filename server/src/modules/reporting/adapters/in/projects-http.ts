import { metrics } from "@opentelemetry/api";
import { Hono } from "hono";
import { problem } from "../../../../shared/http/problem.ts";
import type { RequestVariables } from "../../../../shared/http/request-context.ts";
import {
  type Clock,
  type Decimal,
  formatDecimal,
  type Id,
  type Period,
  parsePeriod,
  periodOf,
} from "../../../../shared/kernel/index.ts";
import type { GetProjectsDashboard, ProjectsDashboard } from "../../application/projects.ts";
import { EUR_SCALE } from "../../domain/month-spend.ts";
import { monthsOf, type PeriodRange, type ProjectNote } from "../../domain/projects.ts";

type Env = {
  Variables: RequestVariables & {
    current: { person: { id: Id<"Person"> }; roles: readonly ("user" | "manager")[] };
  };
};

const views = metrics.getMeter("forge.reporting").createCounter("forge.reporting.projects_views", {
  description: "Lecturas de Proyectos, por cifra (coste o tarifa API) y estado del periodo.",
  unit: "{view}",
});

/** Como mucho un año por petición. */
const MAX_MONTHS = 12;

const eur = (d: Decimal): string => formatDecimal(d, EUR_SCALE);
const eurOrNull = (d: Decimal | null): string | null => (d === null ? null : eur(d));
const hours = (d: Decimal): string => formatDecimal(d, 2);
/** Sin redondear de más: la SPA redondea al presentar (11 § 1). */
const share = (n: number | null): number | null => (n === null ? null : Number(n.toFixed(4)));

const noteView = (note: ProjectNote) =>
  note.rule === "variation"
    ? { rule: note.rule, facts: { ...note.facts, change: share(note.facts.change) } }
    : {
        rule: note.rule,
        facts: {
          ...note.facts,
          amountShare: share(note.facts.amountShare),
          hoursShare: share(note.facts.hoursShare),
        },
      };

const projectsView = (d: ProjectsDashboard) => ({
  from: d.range.from,
  to: d.range.to,
  today: d.today,
  mode: d.mode,
  status: d.status,
  report: d.report,
  area: {
    amountEur: eur(d.area.amountEur),
    amountWithHoursEur: eur(d.area.amountWithHoursEur),
    hours: hours(d.area.hours),
    eurPerHour: eurOrNull(d.area.eurPerHour),
  },
  unattributed: { amountEur: eur(d.unattributed.amountEur), events: d.unattributed.events },
  clients: d.clients.map((c) => ({
    id: c.clientId,
    name: c.name,
    amountEur: eur(c.amountEur),
    projects: c.projects.map((p) => ({
      id: p.projectId,
      name: p.name,
      amountEur: eur(p.amountEur),
      hours: hours(p.hours),
      eurPerHour: eurOrNull(p.eurPerHour),
      overAverage: share(p.overAverage),
      high: p.high,
      days: p.days.map((x) => ({ day: x.day, amountEur: eur(x.amountEur) })),
      notes: p.notes.map(noteView),
      tasks: p.tasks.map((t) => ({
        id: t.chargeCodeId,
        name: t.name,
        ref: t.ref,
        amountEur: eur(t.amountEur),
        hours: hours(t.hours),
        eurPerHour: eurOrNull(t.eurPerHour),
        high: t.high,
      })),
      workItems: p.workItems.map((w) => ({
        id: w.workItemId,
        repository: w.repository,
        number: w.number,
        title: w.title,
        amountEur: eur(w.amountEur),
        tools: w.tools.map((t) => ({ toolKind: t.toolKind, amountEur: eur(t.amountEur) })),
      })),
      // Detalle por persona, solo para managers (D10, D63).
      persons: d.withPersons
        ? p.persons.map((x) => ({ id: x.personId, name: x.name, amountEur: eur(x.amountEur) }))
        : null,
    })),
  })),
});

/** `YYYY-MM` o `YYYY-MM..YYYY-MM` (09 § Periodos de los filtros), sin meses futuros. */
const parseRange = (raw: string | undefined, current: Period): PeriodRange | null => {
  if (raw === undefined) return { from: current, to: current };
  const [a = "", b = a, ...rest] = raw.split("..");
  const from = parsePeriod(a);
  const to = parsePeriod(b);
  if (!from || !to || rest.length > 0 || from > to || to > current) return null;
  const range = { from, to };
  return monthsOf(range).length <= MAX_MONTHS ? range : null;
};

/**
 * `GET /v1/dashboards/projects?period&mode=cost|api` (09 § Dashboards, D20): agregado para todos;
 * «Por persona» y el enlace al informe, solo para managers (D10, D198).
 */
export const projectsRoutes = (deps: { get: GetProjectsDashboard; clock: Clock }): Hono<Env> =>
  new Hono<Env>().get("/", async (c) => {
    const range = parseRange(c.req.query("period"), periodOf(deps.clock.now()));
    if (!range) {
      return problem(
        c,
        400,
        "Periodo no válido",
        `period: AAAA-MM o AAAA-MM..AAAA-MM, hasta el mes en curso y como mucho ${MAX_MONTHS} meses`,
      );
    }
    const mode = c.req.query("mode") ?? "cost";
    if (mode !== "cost" && mode !== "api") {
      return problem(c, 400, "Cifra no válida", "mode: cost o api");
    }
    const { person, roles } = c.var.current;
    const result = await deps.get(
      { personId: person.id, manager: roles.includes("manager") },
      { range, mode },
    );
    views.add(1, { "forge.mode": mode, "forge.period_status": result.status });
    return c.json(projectsView(result));
  });
