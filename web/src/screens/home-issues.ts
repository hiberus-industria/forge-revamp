// Tu trabajo (D36, visual-direction § Tu trabajo): titular de la semana, acción principal y el trazo
// de cada issue (D165), sin React.
import type { components } from "../api/schema.gen.ts";
import {
  formatEuro,
  formatMinutes,
  formatWeekdayDay,
  type IsoDay,
  monthName,
  parseIsoDay,
  roundEuros,
} from "../locale.ts";

export type HomeDashboard = components["schemas"]["HomeDashboard"];
export type WeekIssue = components["schemas"]["WeekIssue"];

const sum = (items: readonly WeekIssue[]): number =>
  items.reduce((total, i) => total + roundEuros(i.costEur), 0);

const issues = (n: number) => (n === 1 ? "una issue" : `${n} issues`);

/**
 * El titular de la semana (11 § 5): entregas, lo que llevas en curso o «Nada esta semana.». `who`:
 * el nombre de pila si la semana es de otra persona (un manager desde Equipo, D92).
 */
export const homeHeadline = (items: readonly WeekIssue[], who: string | null = null): string => {
  const delivered = items.filter((i) => i.delivered);
  if (delivered.length > 0) {
    return `${who ? `${who} entregó` : "Entregaste"} ${issues(delivered.length)} por ${formatEuro(sum(delivered))}`;
  }
  if (items.length > 0) {
    return `${who ? `${who} lleva` : "Llevas"} ${formatEuro(sum(items))} en ${issues(items.length)} en curso`;
  }
  return "Nada esta semana";
};

/** Lo que falta en «Horas»: confirmar el día más antiguo o revisar un envío rechazado. */
export const pendingAction = (
  pending: HomeDashboard["pending"],
  today: IsoDay,
): { day: IsoDay; label: string; figure: string | null; note: string } | null => {
  // De otro mes, con su mes: «el martes 3» sería el de este.
  const name = (day: IsoDay): string => {
    const d = parseIsoDay(day);
    return d.month === parseIsoDay(today).month
      ? `el ${formatWeekdayDay(day)}`
      : `el ${d.day} de ${monthName(d.month)}`;
  };
  const first = pending.unconfirmed[0];
  if (first) {
    const n = pending.unconfirmed.length;
    return {
      day: first,
      label: `Confirmar ${name(first)}`,
      figure: formatMinutes(pending.minutes),
      note: n === 1 ? "sin confirmar" : `sin confirmar en ${n} días`,
    };
  }
  const rejected = pending.rejected[0];
  if (rejected) {
    return {
      day: rejected,
      label: `Revisar ${name(rejected)}`,
      figure: null,
      note: "Redmine no aceptó parte de tus horas.",
    };
  }
  return null;
};

/** D164: «Cierre de noviembre en 3 días.», «Cierre de noviembre hoy.». */
export const closeNote = (close: HomeDashboard["close"]): string | null => {
  if (!close) return null;
  const month = monthName(Number(close.period.slice(5, 7)));
  if (close.daysLeft === null) return `Cierre de ${month} pendiente.`;
  if (close.daysLeft === 0) return `Cierre de ${month} hoy.`;
  return `Cierre de ${month} en ${close.daysLeft === 1 ? "1 día" : `${close.daysLeft} días`}.`;
};

export { type Axis, axis, type Bar, bars, baseline } from "../components/issue-trace.ts";

/** Debajo del título: «picking #142, Feature». */
export const issueMeta = (i: Pick<WeekIssue, "repository" | "number" | "type">): string =>
  `${i.repository.split("/").pop() ?? i.repository} #${i.number}, ${i.type ?? "Sin tipo"}`;

export const groupTotal = (items: readonly WeekIssue[]): string => formatEuro(sum(items));
