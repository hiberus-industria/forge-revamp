import { metrics } from "@opentelemetry/api";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { parseJsonBody } from "../../../../shared/http/body.ts";
import { problem } from "../../../../shared/http/problem.ts";
import type { RequestVariables } from "../../../../shared/http/request-context.ts";
import {
  type Decimal,
  formatDecimal,
  type Id,
  type Period,
  parsePeriod,
} from "../../../../shared/kernel/index.ts";
import type { Checklist, PeriodClose, PeriodSummary } from "../../application/period-close.ts";
import type { CloseError, ReopenError } from "../../domain/period-close.ts";

type Env = { Variables: RequestVariables & { current: { person: { id: Id<"Person"> } } } };
type Ctx = Context<Env>;

const meter = metrics.getMeter("forge.periods");
const commands = meter.createCounter("forge.periods.commands", {
  description: "Cierres y reaperturas de mes, por resultado.",
  unit: "{command}",
});

/** Cuenta la orden y su resultado (`ok` o el tipo de error); el mes no va (cardinalidad). */
const counted = <T extends { ok: boolean; error?: { kind: string } }>(command: string, r: T): T => {
  commands.add(1, {
    "forge.command": command,
    "forge.result": r.ok ? "ok" : (r.error?.kind ?? "error"),
  });
  return r;
};

/** Importes con 6 decimales, como el resto de la API (D142). */
const amount = (d: Decimal): string => formatDecimal(d, 6);
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

const summaryView = (s: PeriodSummary) => ({
  period: s.period,
  status: s.status,
  snapshotVersion: s.snapshotVersion,
  closedAt: iso(s.closedAt),
  closedBy: s.closedBy,
  reopenedAt: iso(s.reopenedAt),
  reopenedBy: s.reopenedBy,
  reopenReason: s.reopenReason,
  target: s.target,
  closeBlockedBy: s.closeBlockedBy,
  beforeLaunch: s.beforeLaunch,
});

const checklistView = (c: Checklist) => ({
  ...summaryView(c.summary),
  undecidedModels: c.undecidedModels,
  unvalued: c.unvalued,
  people: c.people,
  warnings: c.warnings.map((w) => ({ ...w, since: w.since.toISOString() })),
  subscriptions: c.subscriptions.map((s) => ({
    subscriptionId: s.subscriptionId,
    code: s.code,
    name: s.name,
    unit: s.unit,
    units: amount(s.units),
    costUsd: amount(s.costUsd),
    costEur: amount(s.costEur),
    events: s.events,
    unpricedEvents: s.unpricedEvents,
  })),
  adjustments: c.adjustments.map((a) => ({
    adjustsPeriod: a.adjustsPeriod,
    subscriptionId: a.subscriptionId,
    code: a.code,
    name: a.name,
    unit: a.unit,
    costUsd: amount(a.costUsd),
    costEur: amount(a.costEur),
    events: a.events,
  })),
});

const closeError = (c: Ctx, e: CloseError | { kind: "not_found" }) => {
  switch (e.kind) {
    case "not_found":
      return problem(c, 404, "Mes no encontrado");
    case "not_finished":
      return problem(c, 409, "El mes no ha terminado", "Solo se cierra un mes terminado.");
    case "before_launch":
      return problem(
        c,
        409,
        "Mes anterior al lanzamiento",
        `El primer mes que se cierra es ${e.first}.`,
      );
    case "already_closed":
      return problem(c, 409, "Mes ya cerrado");
    case "previous_open":
      return problem(c, 409, "El mes anterior está abierto", `Cierra antes ${e.previous}.`);
    case "blocked":
      return problem(
        c,
        409,
        "Hay cosas por decidir",
        `${e.undecidedModels} modelos sin decidir y ${e.unvalued} usos sin valorar.`,
      );
  }
};

const reopenError = (c: Ctx, e: ReopenError) => {
  switch (e.kind) {
    case "not_closed":
      return problem(c, 409, "El mes no está cerrado");
    case "before_launch":
      return problem(
        c,
        409,
        "Mes anterior al lanzamiento",
        "Sus usos ya no están: no se podría volver a cerrar.",
      );
    case "not_last_closed":
      return problem(
        c,
        409,
        "Solo se reabre el último mes cerrado",
        e.last ? `El último cerrado es ${e.last}.` : undefined,
      );
    case "reason_required":
      return problem(c, 400, "Falta el motivo");
  }
};

const reopenBody = z.object({ reason: z.string().trim().min(1).max(500) });

/**
 * `GET /v1/periods`, `GET /v1/periods/{p}/checklist`, `POST /v1/periods/{p}/close` y
 * `POST /v1/periods/{p}/reopen` (manager, 09 § Periodos). El rol lo exige `requireManager`.
 */
export const periodRoutes = (close: PeriodClose): Hono<Env> => {
  const periodOf = (c: Ctx): Period | null => parsePeriod(c.req.param("period") ?? "");
  return new Hono<Env>()
    .get("/", async (c) => c.json({ items: (await close.list()).map(summaryView) }))
    .get("/:period/checklist", async (c) => {
      const period = periodOf(c);
      if (!period) return problem(c, 404, "Mes no encontrado");
      const r = await close.checklist(period);
      return r.ok ? c.json(checklistView(r.value)) : closeError(c, r.error);
    })
    .post("/:period/close", async (c) => {
      const period = periodOf(c);
      if (!period) return problem(c, 404, "Mes no encontrado");
      const r = counted("close", await close.close(period, c.var.current.person.id));
      return r.ok ? c.json(summaryView(r.value)) : closeError(c, r.error);
    })
    .post("/:period/reopen", async (c) => {
      const period = periodOf(c);
      if (!period) return problem(c, 404, "Mes no encontrado");
      const body = await parseJsonBody(c, reopenBody);
      if (!body.ok) return problem(c, 400, "Falta el motivo", body.error.issues.join("; "));
      const r = counted(
        "reopen",
        await close.reopen(period, c.var.current.person.id, body.value.reason),
      );
      return r.ok ? c.json(summaryView(r.value)) : reopenError(c, r.error);
    });
};
