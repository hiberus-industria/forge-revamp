// Proyectos (09 § Pantallas, 11 § 5 y § 6, visual-direction § Proyectos), sin React: periodos,
// titular, notas y la tira del gasto. Las cifras, el orden y qué va en rojo ya vienen de la API.
import type { components } from "../api/schema.gen.ts";
import { axis } from "../components/issue-trace.ts";
import {
  addIsoDays,
  type CivilDate,
  formatEuros,
  formatNumber,
  formatWeekdayDay,
  type IsoDay,
  monthName,
  parseIsoDay,
  roundEuros,
} from "../locale.ts";
import { toolName } from "./timesheet-model.ts";

export type ProjectsDashboard = components["schemas"]["ProjectsDashboard"];
export type ProjectSpend = components["schemas"]["ProjectSpend"];
type ProjectNote = components["schemas"]["ProjectNote"];
type ProjectTask = ProjectSpend["tasks"][number];
type ProjectWorkItem = ProjectSpend["workItems"][number];
export type AmountMode = ProjectsDashboard["mode"];

/** Filtro de periodo en la URL: sin él, el mes en curso. */
export type PeriodFilter = "month" | "previous" | "quarter";

export const capital = (s: string): string => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;
/** A partir del doble, un % ya no se lee: «8946 %» es «90 veces». */
const TIMES_FROM = 1;
const times = (ratio: number): string =>
  `${ratio >= 10 ? formatNumber(Math.round(ratio)) : formatNumber(Math.round(ratio * 10) / 10)} veces`;
const pct = (share: number): string => `${Math.round(Math.abs(share) * 100)}\u00a0%`;
const monthOf = (period: string): string => monthName(Number(period.slice(5, 7)));

/** El mes de `d` desplazado, `AAAA-MM`. */
export const shift = (d: CivilDate, months: number): string => {
  const index = d.year * 12 + (d.month - 1) + months;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
};

/** `period` de la API para cada filtro (09 § Periodos de los filtros). */
export const periodQuery = (filter: PeriodFilter, today: CivilDate): string => {
  switch (filter) {
    case "month":
      return shift(today, 0);
    case "previous":
      return shift(today, -1);
    case "quarter":
      return `${shift(today, -2)}..${shift(today, 0)}`;
  }
};

/** Chips del filtro: «Diciembre», «Noviembre» y «3 meses». */
export const periodOptions = (today: CivilDate): { id: PeriodFilter; label: string }[] => [
  { id: "month", label: capital(monthOf(shift(today, 0))) },
  { id: "previous", label: capital(monthOf(shift(today, -1))) },
  { id: "quarter", label: "3 meses" },
];

/** «diciembre» o «de octubre a diciembre». */
export const rangeName = (r: { from: string; to: string }): string =>
  r.from === r.to ? monthOf(r.from) : `de ${monthOf(r.from)} a ${monthOf(r.to)}`;

/** Línea de contexto: «Diciembre, mes abierto». */
export const projectsContext = (d: Pick<ProjectsDashboard, "from" | "to" | "status">): string =>
  `${capital(rangeName(d))}${d.status === "open" ? ", mes abierto" : ""}`;

/** Un nombre largo de Redmine, recortado por palabras: el titular cabe en una línea. */
const TITLE_NAME = 48;
const shorten = (name: string): string => {
  if (name.length <= TITLE_NAME) return name;
  const cut = name.slice(0, TITLE_NAME);
  return `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[\s:,./-]+$/, "")}…`;
};

const allProjects = (d: ProjectsDashboard): ProjectSpend[] => d.clients.flatMap((c) => c.projects);
const withHours = (d: ProjectsDashboard): ProjectSpend[] =>
  allProjects(d).filter((p) => p.eurPerHour !== null);
const spent = (d: ProjectsDashboard): boolean => Number(d.area.amountEur) > 0;

/** «de IA» o «a tarifa API», detrás de un importe. */
const kind = (mode: AmountMode): string => (mode === "api" ? "a tarifa API" : "de IA");

/** Horas de Redmine (`"1684.50"`) → «1.684,5». */
export const hoursText = (hours: string): string => formatNumber(Number(hours));

/** Titular (11 § 5): el proyecto con más IA por hora frente a la media. */
export const projectsTitle = (d: ProjectsDashboard): string => {
  if (!spent(d)) {
    return d.unattributed.events > 0
      ? "Ningún proyecto tiene gasto: falta imputarlo."
      : "Aún no hay gasto por proyecto.";
  }
  const [first, ...rest] = withHours(d);
  const top = first ? { ...first, name: shorten(first.name) } : undefined;
  if (!top || top.eurPerHour === null) {
    const n = allProjects(d).length;
    return `${formatEuros(d.area.amountEur)} ${kind(d.mode)} en ${n === 1 ? "un proyecto" : `${n} proyectos`}, sin horas en Redmine.`;
  }
  if (rest.length > 0 && top.overAverage !== null && Math.round(top.overAverage * 100) > 0) {
    return top.overAverage >= TIMES_FROM
      ? `${top.name} usa ${times(1 + top.overAverage)} la IA por hora de la media.`
      : `${top.name} usa un ${pct(top.overAverage)} más de IA por hora que la media.`;
  }
  return `${top.name} usa ${formatEuros(top.eurPerHour)} de IA por hora de trabajo.`;
};

/** Entradilla: el total del área con la misma cuenta que la media (11 § 6). */
export const projectsLead = (d: ProjectsDashboard): string | null => {
  if (!spent(d)) return "Los usos se imputan por la rama de la issue o desde Horas.";
  const { amountWithHoursEur, amountEur, hours, eurPerHour } = d.area;
  if (eurPerHour === null) return null;
  const when = d.from === d.to ? `En ${monthOf(d.from)}` : capital(rangeName(d));
  const verb = d.status === "open" ? "lleva" : "gastó";
  const apart =
    roundEuros(amountWithHoursEur) === roundEuros(amountEur)
      ? ""
      : " Los proyectos sin horas no entran en la media.";
  return `${when}, el área ${verb} ${formatEuros(amountWithHoursEur)} ${kind(d.mode)} en ${hoursText(hours)} horas: ${formatEuros(eurPerHour)} por hora.${apart}`;
};

/** Horas de una fila: «205 h» o, sin ellas, una raya. */
export const hoursCell = (hours: string): string =>
  Number(hours) > 0 ? `${hoursText(hours)}\u00a0h` : "—";

/** La cifra principal: «2,50 €» o «sin horas». */
export const rateCell = (eurPerHour: string | null): string =>
  eurPerHour === null ? "sin horas" : formatEuros(eurPerHour);

/** Frente a la media del área: «+84 %», «−40 %», «igual»; sin horas, una raya. */
export const averageCell = (overAverage: number | null): string => {
  if (overAverage === null) return "—";
  const n = Math.round(overAverage * 100);
  return n === 0 ? "igual" : `${n > 0 ? "+" : "−"}${Math.abs(n)}\u00a0%`;
};

/**
 * Nota del total del área si hay proyectos sin horas: la parte que entra en la media, para que la
 * división cuadre.
 */
export const areaNote = ({ area }: Pick<ProjectsDashboard, "area">): string | null =>
  Number(area.hours) === 0 || roundEuros(area.amountEur) === roundEuros(area.amountWithHoursEur)
    ? null
    : `La media cuenta ${formatEuros(area.amountWithHoursEur)}: los proyectos con horas.`;

/** «#5120 Modelo de simulación» o «Sin tarea». */
export const taskLabel = (t: { ref: string | null; name: string | null }): string =>
  t.name === null ? "Sin tarea" : t.ref ? `#${t.ref} ${t.name}` : t.name;

const concentration = (note: Extract<ProjectNote, { rule: "concentration" }>, hours: boolean) => {
  const { amountShare, hoursShare } = note.facts;
  const worked = hours && hoursShare !== null ? `, con el ${pct(hoursShare)} de las horas` : "";
  return `El ${pct(amountShare)} es ${taskLabel(note.facts)}${worked}.`;
};

const previousName = (r: { from: string; to: string }): string => {
  if (r.from === r.to) return monthOf(r.from);
  const index = (p: string) => Number(p.slice(0, 4)) * 12 + Number(p.slice(5, 7));
  return `los ${index(r.to) - index(r.from) + 1} meses anteriores`;
};

/** Nota al margen (11 § 6): P1 y, si también se cumple, P2 encadenada sin las horas; si no, P2. */
export const projectNote = (notes: readonly ProjectNote[]): string | null => {
  let variation: string | null = null;
  let share: string | null = null;
  for (const n of notes) {
    if (n.rule === "variation") {
      const { change, previous } = n.facts;
      variation =
        change >= TIMES_FROM
          ? `Sube a ${times(1 + change)} lo de ${previousName(previous)}.`
          : `${change > 0 ? "Sube" : "Baja"} un ${pct(change)} desde ${previousName(previous)}.`;
    } else {
      share = concentration(n, variation === null);
    }
  }
  return [variation, share].filter((t) => t !== null).join(" ") || null;
};

/** «gemelo-planta #212». */
export const issueRef = (w: Pick<ProjectWorkItem, "repository" | "number">): string =>
  `${w.repository.split("/").pop() ?? w.repository} #${w.number}`;

/** «Claude Code 91 %, Copilot CLI 9 %» (sin nombres de personas, D59). */
export const toolsLine = (w: ProjectWorkItem): string => {
  const total = Number(w.amountEur);
  return w.tools
    .map((t) => `${toolName(t.toolKind)} ${pct(total > 0 ? Number(t.amountEur) / total : 0)}`)
    .join(", ");
};

/** «Informe de noviembre» o, sin meses cerrados, «Borrador de diciembre» (D198). */
export const reportLabel = (report: NonNullable<ProjectsDashboard["report"]>): string =>
  `${report.status === "closed" ? "Informe" : "Borrador"} de ${monthOf(report.period)}`;

/** Tareas con algo que enseñar: gasto u horas. */
export const visibleTasks = (p: ProjectSpend): ProjectTask[] =>
  p.tasks.filter((t) => Number(t.amountEur) > 0 || Number(t.hours) > 0);

// ── La tira del gasto ────────────────────────────────────────────────────────────────────────

/** Columnas de la tira: un día por columna en un mes; una semana en varios. */
export interface Strip {
  /** Primer día de cada columna. */
  readonly starts: readonly IsoDay[];
  readonly labels: readonly { index: number; text: string; today: boolean }[];
  readonly weekly: boolean;
}

export const strip = (d: Pick<ProjectsDashboard, "from" | "to" | "today">): Strip => {
  const first = `${d.from}-01`;
  let last = `${d.to}-28`;
  while (addIsoDays(last, 1).startsWith(d.to)) last = addIsoDays(last, 1);
  if (d.from === d.to) {
    const a = axis(first, last, d.today);
    return { starts: a.days, labels: a.labels, weekly: false };
  }
  const starts: IsoDay[] = [];
  for (let day = first; day <= last; day = addIsoDays(day, 7)) starts.push(day);
  const labels = starts.flatMap((start, index) => {
    // El mes se rotula en la semana de su día 1.
    const end = addIsoDays(start, 6);
    const day1 = start.endsWith("-01") ? start : `${end.slice(0, 7)}-01`;
    return day1 >= start && day1 <= end && day1 <= last
      ? [{ index, text: monthName(parseIsoDay(day1).month).slice(0, 3), today: false }]
      : [];
  });
  return { starts, labels, weekly: true };
};

/** Gasto de cada columna. */
export const stripAmounts = (s: Strip, days: ProjectSpend["days"]): number[] => {
  const amounts = s.starts.map(() => 0);
  for (const { day, amountEur } of days) {
    let i = s.starts.length - 1;
    while (i >= 0 && (s.starts[i] ?? "") > day) i--;
    if (i >= 0) amounts[i] = (amounts[i] ?? 0) + Number(amountEur);
  }
  return amounts;
};

/** La columna más alta de todos los proyectos: las tiras comparten escala. */
export const stripMax = (d: ProjectsDashboard, s: Strip): number =>
  Math.max(0, ...allProjects(d).flatMap((p) => stripAmounts(s, p.days)));

/** Su ficha: el proyecto y su cliente; nulo si no tiene uso en el periodo. */
export const findProject = (d: ProjectsDashboard, id: string) => {
  for (const client of d.clients) {
    const project = client.projects.find((p) => p.id === id);
    if (project) return { client, project };
  }
  return null;
};

/** «Un 67 % más que la media del área, 0,23 €.»; nulo sin horas con las que comparar. */
export const averageText = (d: ProjectsDashboard, p: ProjectSpend): string | null => {
  if (p.overAverage === null || d.area.eurPerHour === null) return null;
  const n = Math.round(Math.abs(p.overAverage) * 100);
  const than = `la media del área, ${formatEuros(d.area.eurPerHour)}.`;
  return n === 0
    ? `Igual que ${than}`
    : `Un ${n}\u00a0% ${p.overAverage > 0 ? "más" : "menos"} que ${than}`;
};

/** Qué parte es de un total: «67 %». */
export const partOf = (amount: string, total: string): string =>
  Number(total) > 0 ? pct(Number(amount) / Number(total)) : "—";

/** Lo que la tira dice a quien no la ve: «5 días con gasto; el mayor, 40,10 € el jueves 17.». */
export const stripText = (days: ProjectSpend["days"]): string => {
  const top = days.reduce<ProjectSpend["days"][number] | null>(
    (best, x) => (best === null || Number(x.amountEur) > Number(best.amountEur) ? x : best),
    null,
  );
  if (!top) return "Sin gasto en el periodo.";
  const n = days.length === 1 ? "Un día" : `${days.length} días`;
  return `${n} con gasto; el mayor, ${formatEuros(top.amountEur)} el ${formatWeekdayDay(top.day)}.`;
};
