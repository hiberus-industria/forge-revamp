import { metrics } from "@opentelemetry/api";
import { Hono } from "hono";
import { problem } from "../../../../shared/http/problem.ts";
import type { RequestVariables } from "../../../../shared/http/request-context.ts";
import {
  type Decimal,
  formatDecimal,
  parseId,
  parsePeriod,
} from "../../../../shared/kernel/index.ts";
import type { ClientReportDocument, GetClientReport } from "../../application/client-report.ts";
import type { ModelLine, Totals } from "../../domain/client-report.ts";
import { clientReportXlsx } from "../out/xlsx-client-report.ts";

const reports = metrics.getMeter("forge.reports").createCounter("forge.reports.client", {
  description: "Informes de cliente servidos, por formato y estado del mes.",
  unit: "{report}",
});

const amount = (d: Decimal): string => formatDecimal(d, 6);
const amountOrNull = (d: Decimal | null): string | null =>
  d === null ? null : formatDecimal(d, 2);

const totals = (t: Totals) => ({
  costEur: amount(t.costEur),
  apiCostEur: amount(t.apiCostEur),
  events: t.events,
  unpricedEvents: t.unpricedEvents,
});
const model = (m: ModelLine) => ({ modelId: m.modelId, name: m.name, ...totals(m) });

const reportView = (d: ClientReportDocument) => ({
  client: d.client,
  period: d.period,
  status: d.state.status,
  snapshotVersion: d.state.status === "closed" ? d.state.version : null,
  closedAt: d.state.status === "closed" ? (d.state.closedAt?.toISOString() ?? null) : null,
  totals: {
    ...totals(d.totals),
    hours: formatDecimal(d.totals.hours, 2),
    eurPerHour: amountOrNull(d.totals.eurPerHour),
  },
  projects: d.projects.map((p) => ({
    projectId: p.projectId,
    name: p.name,
    ...totals(p),
    hours: formatDecimal(p.hours, 2),
    eurPerHour: amountOrNull(p.eurPerHour),
    tasks: p.tasks.map((t) => ({
      chargeCodeId: t.chargeCodeId,
      name: t.name,
      ref: t.ref,
      ...totals(t),
      hours: formatDecimal(t.hours, 2),
      eurPerHour: amountOrNull(t.eurPerHour),
      workItems: t.workItems.map((w) => ({
        workItemId: w.workItemId,
        repository: w.repository,
        number: w.number,
        title: w.title,
        pullRequests: w.pullRequests,
        ...totals(w),
        models: w.models.map(model),
      })),
      models: t.models.map(model),
    })),
  })),
  adjustments: d.adjustments.map((a) => ({
    adjustsPeriod: a.adjustsPeriod,
    projectId: a.projectId,
    projectName: a.projectName,
    costEur: amount(a.costEur),
    apiCostEur: amount(a.apiCostEur),
  })),
});

/**
 * `GET /v1/reports/clients/{id}?period=YYYY-MM&format=json|xlsx` (manager, D49, D69). El rol lo
 * exige `requireManager` al montarla. Sin nombres de personas (D10, D59).
 */
export const clientReportRoutes = (get: GetClientReport): Hono<{ Variables: RequestVariables }> =>
  new Hono<{ Variables: RequestVariables }>().get("/clients/:id", async (c) => {
    const id = parseId<"Client">(c.req.param("id"));
    if (!id) return problem(c, 404, "Cliente no encontrado");
    const period = parsePeriod(c.req.query("period") ?? "");
    if (!period) return problem(c, 400, "Mes no válido", "period: AAAA-MM");
    const format = c.req.query("format") ?? "json";
    if (format !== "json" && format !== "xlsx") {
      return problem(c, 400, "Formato no válido", "format: json o xlsx");
    }
    const r = await get(id, period);
    if (!r.ok) return problem(c, 404, "Cliente no encontrado");
    reports.add(1, { "forge.format": format, "forge.period_status": r.value.state.status });
    if (format === "json") return c.json(reportView(r.value));
    const file = `forge-${r.value.client.name
      .normalize("NFD")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .toLowerCase()}-${period}.xlsx`;
    const bytes = await clientReportXlsx(r.value);
    return c.body(bytes.buffer as ArrayBuffer, 200, {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${file}"`,
    });
  });
