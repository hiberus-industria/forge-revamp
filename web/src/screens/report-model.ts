// Textos y cálculos del informe de cliente (visual-direction § Informe de cliente, D49, D69, D103,
// D194, D195): sin React, para probarlos solos. Sin nombres de personas (D10, D59).
import { type Api, ApiError, unwrap } from "../api/client.ts";
import type { components } from "../api/schema.gen.ts";
import {
  formatEuros,
  formatNumber,
  type IsoDay,
  madridDate,
  monthName,
  parseIsoDay,
  roundEuros,
} from "../locale.ts";
import { type Client, sortClients } from "./catalog-model.ts";
import { periodMonthName } from "./period-close-model.ts";
import { repoName } from "./timesheet-model.ts";

export type ClientReport = components["schemas"]["ClientReport"];
export type ReportProject = ClientReport["projects"][number];
export type ReportTask = ReportProject["tasks"][number];
export type ReportWorkItem = ReportTask["workItems"][number];
type ReportModel = ReportTask["models"][number];

/** Nivel de detalle (D49). */
export type ReportLevel = "projects" | "tasks" | "prs";
export const LEVELS: readonly { id: ReportLevel; label: string }[] = [
  { id: "projects", label: "Proyectos" },
  { id: "tasks", label: "Tareas" },
  { id: "prs", label: "PR y modelos" },
];

const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** «diciembre de 2026». */
export const periodLabel = (period: string): string =>
  `${periodMonthName(period)} de ${period.slice(0, 4)}`;

/** «3 de diciembre de 2026». */
const longDate = (d: { year: number; month: number; day: number }): string =>
  `${d.day} de ${monthName(d.month)} de ${d.year}`;

/** Horas de Redmine (`"1684.50"`) → «1.684,5 h». */
export const formatReportHours = (hours: string): string => `${hoursNumber(hours)}\u00a0h`;
const hoursNumber = (hours: string): string => formatNumber(Math.round(Number(hours) * 100) / 100);

/** € de IA por hora; «—» sin horas. */
export const formatPerHour = (eurPerHour: string | null): string =>
  eurPerHour === null ? "—" : formatEuros(eurPerHour);

/** Título y entradilla de la pantalla. */
export const reportHeadline = (r: ClientReport): { title: string; lead: string } => {
  const month = periodMonthName(r.period);
  return r.status === "closed"
    ? {
        title: `Informe de ${month}`,
        lead: "Cerrado y listo para enviar.",
      }
    : {
        title: `Borrador de ${month}`,
        lead: "Las cifras pueden cambiar hasta el cierre.",
      };
};

/** La línea del emisor: «Emitido el 3 de diciembre de 2026» o «Borrador del 18 de diciembre de 2026». */
export const issuedLine = (r: ClientReport, today: IsoDay): string =>
  r.status === "closed" && r.closedAt
    ? `Emitido el ${longDate(madridDate(new Date(r.closedAt)))}`
    : `Borrador del ${longDate(parseIsoDay(today))}`;

const projectsWord = (n: number): string =>
  n === 1 ? "un proyecto" : `${formatNumber(n)} proyectos`;

/**
 * La frase del total: coste de IA, horas, IA por hora, proyectos y la cifra a tarifa API. Con
 * ajustes publicados, una frase más (D194).
 */
export const reportSummary = (r: ClientReport): string => {
  const t = r.totals;
  const n = r.projects.length;
  const hours = Number(t.hours) > 0;
  const head = hours
    ? `${formatEuros(t.costEur)} de IA en ${hoursNumber(t.hours)} horas de trabajo: ${formatPerHour(t.eurPerHour)} por hora, en ${projectsWord(n)}.`
    : `${formatEuros(t.costEur)} de IA en ${projectsWord(n)}, sin horas en Redmine.`;
  const api = ` A la tarifa API de los proveedores serían ${formatEuros(t.apiCostEur)}.`;
  const adj = adjustmentsTotal(r);
  const adjustments =
    r.adjustments.length > 0
      ? ` Además, ${formatEuros(adj)} de ajustes de ${monthsOf(r.adjustments.map((a) => a.adjustsPeriod))}.`
      : "";
  return `${head}${api}${adjustments}`;
};

const monthsOf = (periods: readonly string[]): string => {
  const names = [...new Set(periods)].sort().map(periodMonthName);
  return names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} y ${names[names.length - 1]}`;
};

export const adjustmentsTotal = (r: ClientReport): string =>
  r.adjustments.reduce((sum, a) => sum + Number(a.costEur), 0).toFixed(6);

/** «+3,12 €» o «−1,50 €». */
export const signedEuros = (text: string): string =>
  roundEuros(text) >= 0 ? `+${formatEuros(text)}` : formatEuros(text);

/** «12 usos sin precio, a 0 €» (D103); vacío sin ninguno. */
export const unpricedLine = (n: number): string =>
  n > 0 ? `${formatNumber(n)} ${n === 1 ? "uso sin precio" : "usos sin precio"}, a 0\u00a0€` : "";

/** «#5120 Modelo de simulación»; sin número de Redmine, solo el nombre («Sin tarea»). */
export const taskName = (t: Pick<ReportTask, "ref" | "name">): string =>
  t.ref ? `#${t.ref} ${t.name}` : t.name;

/** «gemelo-planta #212». */
export const workItemRef = (w: Pick<ReportWorkItem, "repository" | "number">): string =>
  w.number === null ? repoName(w.repository) : `${repoName(w.repository)} #${w.number}`;

/** «PR #212, #215»; las de otro repositorio, con su nombre. Vacío sin PR. */
export const pullRequestsLine = (w: ReportWorkItem): string => {
  if (w.pullRequests.length === 0) return "";
  const refs = w.pullRequests.map((p) =>
    p.repository === w.repository ? `#${p.number}` : `${repoName(p.repository)} #${p.number}`,
  );
  return `PR ${refs.join(", ")}`;
};

/**
 * Los modelos de un proyecto: «Claude Sonnet 5.5 (62 %), GPT-5.3 Codex (24 %), otros (14 %)». Los
 * dos de más coste y, si hay más de tres, el resto como «otros». Vacío sin coste.
 */
export const projectModels = (p: ReportProject): string => {
  const byName = new Map<string, number>();
  const add = (m: ReportModel) => byName.set(m.name, (byName.get(m.name) ?? 0) + Number(m.costEur));
  for (const t of p.tasks) {
    for (const m of t.models) add(m);
    for (const w of t.workItems) for (const m of w.models) add(m);
  }
  const total = [...byName.values()].reduce((a, b) => a + b, 0);
  if (total <= 0) return "";
  const sorted = [...byName].sort((a, b) => b[1] - a[1]);
  const pct = (v: number) => `${Math.round((v / total) * 100)}\u00a0%`;
  const shown = sorted.length > 3 ? sorted.slice(0, 2) : sorted;
  const rest = sorted.slice(shown.length).reduce((a, [, v]) => a + v, 0);
  const parts = shown.map(([name, v]) => `${name} (${pct(v)})`);
  if (rest > 0) parts.push(`otros (${pct(rest)})`);
  return parts.join(", ");
};

/** La fecha de las cifras al pie: cerradas el día del cierre o provisionales a hoy. */
export const figuresLine = (r: ClientReport, today: IsoDay): string => {
  if (r.status === "closed" && r.closedAt) {
    const version =
      r.snapshotVersion && r.snapshotVersion > 1 ? `, versión ${r.snapshotVersion}` : "";
    return `Cifras cerradas el ${longDate(madridDate(new Date(r.closedAt)))}${version}.`;
  }
  return `Cifras provisionales a ${longDate(parseIsoDay(today))}.`;
};

/** Nombre del Excel si la respuesta no lo trae: el mismo que pone el servidor. */
export const excelFileName = (clientName: string, period: string): string =>
  `forge-${clientName
    .normalize("NFD")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .toLowerCase()}-${period}.xlsx`;

/** El nombre de fichero de `Content-Disposition: attachment; filename="…"`. */
export const fileNameFrom = (disposition: string | null): string | null =>
  disposition ? (/filename="([^"]+)"/.exec(disposition)?.[1] ?? null) : null;

/** Etiqueta del mes en el filtro: «Diciembre (abierto)» o «Noviembre». */
export const monthOption = (
  period: string,
  status: "open" | "closed",
  currentYear: number,
): string => {
  const year = Number(period.slice(0, 4)) === currentYear ? "" : ` de ${period.slice(0, 4)}`;
  return `${capital(periodMonthName(period))}${year}${status === "open" ? " (abierto)" : ""}`;
};

/**
 * Si un cliente tiene informe del mes: con ajustes o con uso. De uno archivado no bastan las horas de
 * Redmine, que también dan un proyecto a 0 € (D86).
 */
export const hasReport = (client: Client, r: ClientReport): boolean =>
  r.adjustments.length > 0 || (client.archived ? r.totals.events > 0 : r.projects.length > 0);

/**
 * Los clientes del filtro: los activos por nombre y, al final, los archivados con uso o ajustes en
 * el mes (`archivedInMonth`). El elegido sale siempre, para que el filtro diga de quién es el informe.
 */
export const reportClients = (
  clients: readonly Client[],
  archivedInMonth: ReadonlySet<string>,
  chosen: string | undefined,
): Client[] =>
  sortClients(clients).filter((c) => !c.archived || c.id === chosen || archivedInMonth.has(c.id));

/** El informe en JSON (la misma ruta da el Excel con `format=xlsx`). */
export const fetchReport = async (api: Api, id: string, period: string): Promise<ClientReport> => {
  const data = unwrap(
    await api.GET("/v1/reports/clients/{id}", { params: { path: { id }, query: { period } } }),
  );
  if (typeof data === "string") throw new ApiError(406, null);
  return data;
};
