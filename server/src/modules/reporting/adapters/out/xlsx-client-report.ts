// Excel del informe de cliente (D49, `exceljs`): Resumen por proyecto, Tareas con horas y €/h,
// Detalle hasta el modelo (su suma es la del snapshot del cliente) y, si los hay, Ajustes.
import ExcelJS from "exceljs";
import { type Decimal, formatDecimal } from "../../../../shared/kernel/index.ts";
import type { ClientReportDocument } from "../../application/client-report.ts";

const EUR = '#,##0.00 "€"';
const HOURS = "#,##0.00";

/** Número para la celda; las cifras exactas (6 decimales) se redondean solo al mostrar. */
const n = (d: Decimal | null): number | null => (d === null ? null : Number(formatDecimal(d, 6)));

const MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];

export const monthName = (period: string): string =>
  `${MONTHS[Number(period.slice(5, 7)) - 1]} de ${period.slice(0, 4)}`;

const sheet = (
  book: ExcelJS.Workbook,
  name: string,
  columns: readonly { header: string; key: string; width: number; numFmt?: string }[],
): ExcelJS.Worksheet => {
  const ws = book.addWorksheet(name);
  ws.columns = columns.map((c) => ({
    header: c.header,
    key: c.key,
    width: c.width,
    ...(c.numFmt ? { style: { numFmt: c.numFmt } } : {}),
  }));
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  return ws;
};

export const clientReportXlsx = async (doc: ClientReportDocument): Promise<Uint8Array> => {
  const book = new ExcelJS.Workbook();
  book.creator = "Forge";
  book.title = `Informe de ${doc.client.name}, ${monthName(doc.period)}`;

  const summary = sheet(book, "Resumen", [
    { header: "Proyecto", key: "project", width: 36 },
    { header: "Coste IA (€)", key: "cost", width: 16, numFmt: EUR },
    { header: "Tarifa API (€)", key: "api", width: 16, numFmt: EUR },
    { header: "Horas", key: "hours", width: 10, numFmt: HOURS },
    { header: "IA por hora (€/h)", key: "perHour", width: 18, numFmt: EUR },
    { header: "Usos sin precio", key: "unpriced", width: 16 },
  ]);
  for (const p of doc.projects) {
    summary.addRow({
      project: p.name,
      cost: n(p.costEur),
      api: n(p.apiCostEur),
      hours: n(p.hours),
      perHour: n(p.eurPerHour),
      unpriced: p.unpricedEvents,
    });
  }
  const total = summary.addRow({
    project: "Total",
    cost: n(doc.totals.costEur),
    api: n(doc.totals.apiCostEur),
    hours: n(doc.totals.hours),
    perHour: n(doc.totals.eurPerHour),
    unpriced: doc.totals.unpricedEvents,
  });
  total.font = { bold: true };
  summary.addRow({});
  summary.addRow({
    project:
      doc.state.status === "closed"
        ? `Mes cerrado (versión ${doc.state.version}).`
        : "Borrador: las cifras pueden cambiar hasta el cierre.",
  });

  const tasks = sheet(book, "Tareas", [
    { header: "Proyecto", key: "project", width: 30 },
    { header: "Tarea", key: "task", width: 40 },
    { header: "Redmine", key: "ref", width: 10 },
    { header: "Coste IA (€)", key: "cost", width: 16, numFmt: EUR },
    { header: "Tarifa API (€)", key: "api", width: 16, numFmt: EUR },
    { header: "Horas", key: "hours", width: 10, numFmt: HOURS },
    { header: "IA por hora (€/h)", key: "perHour", width: 18, numFmt: EUR },
  ]);
  for (const p of doc.projects) {
    for (const t of p.tasks) {
      tasks.addRow({
        project: p.name,
        task: t.name,
        ref: t.ref ? Number(t.ref) || t.ref : null,
        cost: n(t.costEur),
        api: n(t.apiCostEur),
        hours: n(t.hours),
        perHour: n(t.eurPerHour),
      });
    }
  }

  const detail = sheet(book, "Detalle", [
    { header: "Proyecto", key: "project", width: 30 },
    { header: "Tarea", key: "task", width: 36 },
    { header: "Issue", key: "issue", width: 44 },
    { header: "PR", key: "prs", width: 20 },
    { header: "Modelo", key: "model", width: 28 },
    { header: "Coste IA (€)", key: "cost", width: 16, numFmt: EUR },
    { header: "Tarifa API (€)", key: "api", width: 16, numFmt: EUR },
    { header: "Usos", key: "events", width: 8 },
    { header: "Usos sin precio", key: "unpriced", width: 16 },
  ]);
  for (const p of doc.projects) {
    for (const t of p.tasks) {
      const leaves = [
        ...t.workItems.flatMap((w) =>
          w.models.map((m) => ({
            issue: `${w.repository.replace(/^github\.com\//, "")}#${w.number ?? ""} ${w.title}`,
            prs: w.pullRequests.map((pr) => `#${pr.number}`).join(", "),
            m,
          })),
        ),
        ...t.models.map((m) => ({ issue: "", prs: "", m })),
      ];
      for (const { issue, prs, m } of leaves) {
        detail.addRow({
          project: p.name,
          task: t.name,
          issue,
          prs,
          model: m.name,
          cost: n(m.costEur),
          api: n(m.apiCostEur),
          events: m.events,
          unpriced: m.unpricedEvents,
        });
      }
    }
  }

  if (doc.adjustments.length > 0) {
    const adj = sheet(book, "Ajustes", [
      { header: "Mes ajustado", key: "period", width: 18 },
      { header: "Proyecto", key: "project", width: 30 },
      { header: "Coste IA (€)", key: "cost", width: 16, numFmt: EUR },
      { header: "Tarifa API (€)", key: "api", width: 16, numFmt: EUR },
    ]);
    for (const a of doc.adjustments) {
      adj.addRow({
        period: monthName(a.adjustsPeriod),
        project: a.projectName,
        cost: n(a.costEur),
        api: n(a.apiCostEur),
      });
    }
  }

  return new Uint8Array(await book.xlsx.writeBuffer());
};
