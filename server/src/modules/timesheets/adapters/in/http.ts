import { metrics } from "@opentelemetry/api";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { parseJsonBody } from "../../../../shared/http/body.ts";
import { problem } from "../../../../shared/http/problem.ts";
import type { RequestVariables } from "../../../../shared/http/request-context.ts";
import {
  type Day,
  type Decimal,
  daysBetween,
  formatDecimal,
  type Id,
  parseDay,
  type WorkCalendar,
} from "../../../../shared/kernel/index.ts";
import type { ActiveContextError, Target } from "../../../attribution/index.ts";
import type { ActiveContexts } from "../../application/active-context.ts";
import type {
  AssignTargetView,
  DaySummary,
  DayView,
  TimesheetError,
  Timesheets,
  UseSelection,
} from "../../application/timesheets.ts";

/** Lo que estos adaptadores necesitan de la petición autenticada (lo pone `requirePerson`). */
type Env = { Variables: RequestVariables & { current: { person: { id: Id<"Person"> } } } };
type Ctx = Context<Env>;

const meter = metrics.getMeter("forge.timesheets");
const commands = meter.createCounter("forge.timesheets.commands", {
  description:
    "Órdenes de «Horas» (confirmar, reabrir, minutos, asignar, deshacer), por resultado.",
  unit: "{command}",
});

/** Cuenta la orden y su resultado (`ok` o el tipo de error), sin datos de la persona. */
const counted = <T extends { ok: boolean; error?: { kind: string } }>(command: string, r: T): T => {
  commands.add(1, {
    "forge.command": command,
    "forge.result": r.ok ? "ok" : (r.error?.kind ?? "error"),
  });
  return r;
};

/** Importes con 6 decimales: se redondean al presentar (D142). */
const eur = (d: Decimal | null): string | null => (d ? formatDecimal(d, 6) : null);

const dayView = (v: DayView) => ({
  day: v.day,
  status: v.status,
  confirmedAt: v.confirmedAt?.toISOString() ?? null,
  periodClosed: v.periodClosed,
  version: v.version,
  uses: v.uses,
  lines: v.lines.map((l) => ({
    id: l.id,
    chargeCode: l.chargeCode,
    minutesSuggested: l.minutesSuggested,
    minutesFinal: l.minutesFinal,
    minutes: l.minutes,
    uses: l.uses,
    costEur: eur(l.costEur),
    origins: l.origins.map((o) => ({
      source: o.source,
      workItem: o.workItem,
      workItemSource: o.workItemSource,
      uses: o.uses,
      costEur: eur(o.costEur),
      manualUsageEventIds: o.manualUsageEventIds,
    })),
    export: l.export
      ? {
          status: l.export.status,
          errorKind: l.export.errorKind,
          error: l.export.error,
          sentAt: l.export.sentAt?.toISOString() ?? null,
        }
      : null,
  })),
  unassigned: {
    uses: v.unassigned.uses,
    groups: v.unassigned.groups.map((g) => ({
      key: g.key,
      kind: g.kind,
      repository: g.repository,
      branch: g.branch,
      path: g.path,
      uses: g.uses,
      costEur: eur(g.costEur),
      tools: g.tools,
      usageEventIds: g.usageEventIds,
      workItems: g.workItems,
    })),
  },
  export: v.export,
  newSinceConfirm: v.newSinceConfirm,
  workday: v.workday,
});

const summaryView = (d: DaySummary) => d;
const targetView = (t: AssignTargetView) => t;

const timesheetError = (c: Ctx, error: TimesheetError) => {
  switch (error.kind) {
    case "stale":
      return problem(c, 409, "El día ha cambiado", "Vuelve a cargarlo y revísalo antes de seguir.");
    case "day_confirmed":
      return problem(c, 409, "Día confirmado", "Reábrelo para cambiarlo.");
    case "period_closed":
      return problem(c, 409, "Mes cerrado", "Los días de un mes cerrado no cambian.");
    case "unresolved":
      return problem(
        c,
        409,
        "Quedan usos sin tarea",
        `Asigna los ${error.count} usos «Sin tarea» antes de confirmar.`,
      );
    case "not_found":
      return problem(c, 404, "No encontrado");
    case "unknown_target":
      return problem(
        c,
        422,
        "Tarea o issue no válida",
        "No existe o la tarea no admite horas (cerrada, borrada o de un proyecto archivado).",
      );
    case "empty_day":
      return problem(c, 409, "Día sin actividad", "No hay usos que confirmar.");
    case "future_day":
      return problem(c, 400, "Día futuro");
  }
};

const activeContextError = (c: Ctx, error: ActiveContextError | { kind: "unknown_device" }) => {
  switch (error.kind) {
    case "unknown_target":
      return problem(c, 422, "Tarea o issue no válida");
    case "invalid_window":
      return problem(c, 400, "Final no válido", "until debe ir después de ahora.");
    case "unknown_device":
      return problem(c, 404, "Dispositivo no encontrado");
  }
};

const ids = z.array(z.uuid()).min(1).max(5000);
const selection = z.union([
  z.object({ usageEventIds: ids }),
  z.object({ groupKey: z.string().min(1).max(2000) }),
  z.object({ lineId: z.uuid() }),
]);
const assignBody = z.intersection(
  z.union([z.object({ usageEventIds: ids }), z.object({ groupKey: z.string().min(1).max(2000) })]),
  z.union([z.object({ chargeCodeId: z.uuid() }), z.object({ workItemId: z.uuid() })]),
);
const versionBody = z.object({ version: z.string().min(1).max(64) });
const minutesBody = z.object({
  version: z.string().min(1).max(64),
  minutes: z
    .number()
    .int()
    .min(0)
    .max(1440)
    .refine((m) => m % 15 === 0, "múltiplo de 15")
    .nullable(),
});
const activeContextBody = z.intersection(
  z.union([z.object({ chargeCodeId: z.uuid() }), z.object({ workItemId: z.uuid() })]),
  z.object({ until: z.iso.datetime({ offset: true }).optional(), deviceId: z.uuid().optional() }),
);

const toTarget = (t: { chargeCodeId: string } | { workItemId: string }): Target =>
  "chargeCodeId" in t
    ? { kind: "charge_code", id: t.chargeCodeId as never }
    : { kind: "work_item", id: t.workItemId as never };

const toSelection = (
  s: { usageEventIds: string[] } | { groupKey: string } | { lineId: string },
): UseSelection =>
  "usageEventIds" in s
    ? { usageEventIds: s.usageEventIds }
    : "groupKey" in s
      ? { groupKey: s.groupKey }
      : { lineId: s.lineId };

/** Como mucho tres meses por petición de la lista de días. */
const MAX_RANGE_DAYS = 92;

const dateParam = (c: Ctx): Day | null => parseDay(c.req.param("date") ?? "");

/**
 * «Horas» (09 § API REST): `/me/timesheets…`, `/me/assign-targets` y el contexto activo
 * (`/me/active-context`). Todo de la persona autenticada.
 */
export const timesheetRoutes = (deps: {
  timesheets: Timesheets;
  activeContexts: ActiveContexts;
}) => {
  const { timesheets } = deps;
  const sheets = new Hono<Env>()
    .get("/", async (c) => {
      const from = parseDay(c.req.query("from") ?? "");
      const to = parseDay(c.req.query("to") ?? "");
      if (!from || !to || from > to) {
        return problem(c, 400, "Rango no válido", "from y to: AAAA-MM-DD, from ≤ to.");
      }
      if (daysBetween(from, to).length > MAX_RANGE_DAYS) {
        return problem(c, 400, "Rango demasiado largo", `Como mucho ${MAX_RANGE_DAYS} días.`);
      }
      const days = await timesheets.list(c.var.current.person.id, from, to);
      return c.json({ days: days.map(summaryView) });
    })
    .get("/:date", async (c) => {
      const day = dateParam(c);
      if (!day) return problem(c, 400, "Fecha no válida", "AAAA-MM-DD.");
      return c.json(dayView(await timesheets.view(c.var.current.person.id, day)));
    })
    .patch("/:date/lines/:lineId", async (c) => {
      const day = dateParam(c);
      if (!day) return problem(c, 400, "Fecha no válida", "AAAA-MM-DD.");
      const body = await parseJsonBody(c, minutesBody);
      if (!body.ok) return problem(c, 400, "Cuerpo no válido", body.error.issues.join("; "));
      const r = counted(
        "set_minutes",
        await timesheets.setMinutes(
          c.var.current.person.id,
          day,
          c.req.param("lineId"),
          body.value.minutes,
          body.value.version,
        ),
      );
      return r.ok ? c.json(dayView(r.value)) : timesheetError(c, r.error);
    })
    .post("/:date/assign", async (c) => {
      const day = dateParam(c);
      if (!day) return problem(c, 400, "Fecha no válida", "AAAA-MM-DD.");
      const body = await parseJsonBody(c, assignBody);
      if (!body.ok) return problem(c, 400, "Cuerpo no válido", body.error.issues.join("; "));
      const r = counted(
        "assign",
        await timesheets.assign(
          c.var.current.person.id,
          day,
          toSelection(body.value),
          toTarget(body.value),
        ),
      );
      return r.ok ? c.json(dayView(r.value)) : timesheetError(c, r.error);
    })
    .delete("/:date/assign", async (c) => {
      const day = dateParam(c);
      if (!day) return problem(c, 400, "Fecha no válida", "AAAA-MM-DD.");
      const body = await parseJsonBody(c, selection);
      if (!body.ok) return problem(c, 400, "Cuerpo no válido", body.error.issues.join("; "));
      const r = counted(
        "unassign",
        await timesheets.unassign(c.var.current.person.id, day, toSelection(body.value)),
      );
      return r.ok ? c.json(dayView(r.value)) : timesheetError(c, r.error);
    })
    .post("/:date/confirm", async (c) => {
      const day = dateParam(c);
      if (!day) return problem(c, 400, "Fecha no válida", "AAAA-MM-DD.");
      const body = await parseJsonBody(c, versionBody);
      if (!body.ok) return problem(c, 400, "Cuerpo no válido", body.error.issues.join("; "));
      const r = counted(
        "confirm",
        await timesheets.confirm(c.var.current.person.id, day, body.value.version),
      );
      return r.ok ? c.json(dayView(r.value)) : timesheetError(c, r.error);
    })
    .post("/:date/reopen", async (c) => {
      const day = dateParam(c);
      if (!day) return problem(c, 400, "Fecha no válida", "AAAA-MM-DD.");
      const r = counted("reopen", await timesheets.reopen(c.var.current.person.id, day));
      return r.ok ? c.json(dayView(r.value)) : timesheetError(c, r.error);
    });

  const assignTargets = new Hono<Env>().get("/", async (c) => {
    const q = (c.req.query("q") ?? "").slice(0, 200);
    const t = await timesheets.assignTargets(c.var.current.person.id, q);
    return c.json({
      recent: t.recent.map(targetView),
      assigned: t.assigned.map(targetView),
      results: t.results.map(targetView),
    });
  });

  const activeContext = new Hono<Env>()
    .post("/", async (c) => {
      const body = await parseJsonBody(c, activeContextBody);
      if (!body.ok) return problem(c, 400, "Cuerpo no válido", body.error.issues.join("; "));
      const r = await deps.activeContexts.set(c.var.current.person.id, toTarget(body.value), {
        ...(body.value.until ? { until: new Date(body.value.until) } : {}),
        ...(body.value.deviceId ? { deviceId: body.value.deviceId } : {}),
      });
      return r.ok
        ? c.json({ until: r.value.until.toISOString() }, 201)
        : activeContextError(c, r.error);
    })
    .delete("/", async (c) => {
      await deps.activeContexts.clear(c.var.current.person.id);
      return c.body(null, 204);
    });

  return { timesheets: sheets, assignTargets, activeContext };
};

/** `GET /v1/work-calendar?year` (09, D108): la jornada de cada día del año. */
export const workCalendarRoutes = (calendar: WorkCalendar) =>
  new Hono<Env>().get("/", (c) => {
    const raw = c.req.query("year");
    const year = raw === undefined ? new Date().getUTCFullYear() : Number(raw);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      return problem(c, 400, "Año no válido", "year: entre 2000 y 2100.");
    }
    const days = daysBetween(`${year}-01-01` as Day, `${year}-12-31` as Day).map((day) => ({
      day,
      hours: calendar.hoursOn(day),
      kind: calendar.kindOf(day),
    }));
    const months = Array.from({ length: 12 }, (_, i) => {
      const period = `${year}-${String(i + 1).padStart(2, "0")}`;
      return {
        period,
        hours: days.filter((d) => d.day.startsWith(period)).reduce((s, d) => s + d.hours, 0),
      };
    });
    return c.json({
      year,
      covered: calendar.covers(year),
      hours: months.reduce((s, m) => s + m.hours, 0),
      months,
      days,
    });
  });
