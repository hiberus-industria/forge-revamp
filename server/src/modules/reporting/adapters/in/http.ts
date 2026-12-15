import { Hono } from "hono";
import { problem } from "../../../../shared/http/problem.ts";
import type { RequestVariables } from "../../../../shared/http/request-context.ts";
import {
  type Decimal,
  formatDecimal,
  type Id,
  parseDay,
  parseId,
} from "../../../../shared/kernel/index.ts";
import type { GetHomeDashboard, HomeDashboard } from "../../application/home.ts";
import type { PersonExists } from "../../application/ports.ts";
import { EUR_SCALE, isMonday } from "../../domain/month-spend.ts";

/** Lo que necesita de la petición autenticada (lo pone `requirePerson` de identity). */
type Env = {
  Variables: RequestVariables & {
    current: { person: { id: Id<"Person"> }; roles: readonly ("user" | "manager")[] };
  };
};

const eur = (d: Decimal): string => formatDecimal(d, EUR_SCALE);

const homeView = ({ week, today, pending, close, issues, spend }: HomeDashboard) => ({
  week,
  today,
  pending: {
    unconfirmed: pending.unconfirmed,
    minutes: pending.minutes,
    costEur: eur(pending.costEur),
    rejected: pending.rejected,
  },
  close,
  issues: {
    from: issues.window.from,
    to: issues.window.to,
    items: issues.items.map((i) => ({
      id: i.id,
      repository: i.repository,
      number: i.number,
      title: i.title,
      type: i.type,
      delivered: i.delivered,
      closedAt: i.closedAt?.toISOString() ?? null,
      costEur: eur(i.costEur),
      sessions: i.sessions.map((s) => ({ day: s.day, costEur: eur(s.costEur) })),
    })),
  },
  spend: {
    period: spend.period,
    totalEur: eur(spend.totalEur),
    forecastEur: spend.forecastEur ? eur(spend.forecastEur) : null,
    days: spend.days.map((d) => ({
      day: d.day,
      costEur: eur(d.costEur),
      workingDay: d.workingDay,
      confirmed: d.confirmed,
    })),
    subscriptions: spend.subscriptions.map((s) => ({
      id: s.id,
      name: s.name,
      costEur: eur(s.costEur),
    })),
  },
});

/** `GET /v1/dashboards/home?week&personId` (09 § Dashboards); `personId` solo manager (D92). */
export const dashboardRoutes = (deps: {
  home: GetHomeDashboard;
  personExists: PersonExists;
}): Hono<Env> =>
  new Hono<Env>().get("/home", async (c) => {
    const rawWeek = c.req.query("week");
    const week = rawWeek === undefined ? null : parseDay(rawWeek);
    if (week === null && rawWeek !== undefined) {
      return problem(c, 400, "Semana no válida", "week: fecha del lunes, AAAA-MM-DD");
    }
    if (week !== null && !isMonday(week)) {
      return problem(c, 400, "Semana no válida", "week debe ser un lunes");
    }
    const { person, roles } = c.var.current;
    const rawPerson = c.req.query("personId");
    let personId = person.id;
    if (rawPerson !== undefined) {
      const id = parseId<"Person">(rawPerson);
      if (!id) return problem(c, 404, "Persona no encontrada");
      if (id !== person.id) {
        if (!roles.includes("manager")) {
          return problem(
            c,
            403,
            "Solo para managers",
            "Ver el trabajo de otra persona es de managers.",
          );
        }
        if (!(await deps.personExists(id))) return problem(c, 404, "Persona no encontrada");
      }
      personId = id;
    }
    return c.json(homeView(await deps.home(personId, week)));
  });
