// Tu trabajo (D36, visual-direction § Tu trabajo): titular de la semana, acción principal y el trazo
// de cada issue (D165), sin React.
import type { components } from "../api/schema.gen.ts";
import {
  formatEuro,
  formatEuros,
  formatMinutes,
  formatWeekdayDay,
  type IsoDay,
  monthName,
  parseIsoDay,
  roundEuros,
} from "../locale.ts";
import { weekLead } from "./work-unit-text.ts";

export type HomeDashboard = components["schemas"]["HomeDashboard"];
export type WeekIssue = components["schemas"]["WeekIssue"];

const sum = (items: readonly WeekIssue[]): number =>
  items.reduce((total, i) => total + roundEuros(i.costEur), 0);

const issues = (n: number) => (n === 1 ? "una issue" : `${n} issues`);

/**
 * El titular de la semana (11 § 5): entregas, lo que llevas en curso o «Nada esta semana.»; la
 * entradilla, las issues caras o la nota de más peso. `who`: el nombre de pila si la semana es de
 * otra persona (un manager desde Equipo, D92).
 */
export const homeHeadline = (
  items: readonly WeekIssue[],
  who: string | null = null,
): { title: string; lead: string | null } => {
  const delivered = items.filter((i) => i.delivered);
  const ongoing = items.filter((i) => !i.delivered);
  const notes = weekLead(
    items.map((i) => ({
      type: i.type,
      note: i.unit?.note ?? null,
      expensive: i.unit?.expensive ?? false,
    })),
  );
  const delivers = who ? `${who} entregó` : "Entregaste";
  const carries = who ? `${who} lleva` : "Llevas";
  if (delivered.length > 0) {
    return {
      title: `${delivers} ${issues(delivered.length)} por ${formatEuro(sum(delivered))}.`,
      lead:
        notes ??
        (ongoing.length > 0
          ? `Y ${who ? "lleva" : "llevas"} ${formatEuro(sum(ongoing))} en ${issues(ongoing.length)} en curso.`
          : null),
    };
  }
  if (ongoing.length > 0) {
    return {
      title: `${carries} ${formatEuro(sum(ongoing))} en ${issues(ongoing.length)} en curso.`,
      lead: notes,
    };
  }
  return { title: "Nada esta semana.", lead: null };
};

/** La acción principal: confirmar el día pendiente más antiguo o revisar un envío rechazado. */
export const pendingAction = (
  pending: HomeDashboard["pending"],
): { day: IsoDay; label: string; note: string } | null => {
  const first = pending.unconfirmed[0];
  if (first) {
    const n = pending.unconfirmed.length;
    const what = `${formatMinutes(pending.minutes)} y ${formatEuros(pending.costEur)} sin enviar a Redmine.`;
    return {
      day: first,
      label: `Confirmar el ${formatWeekdayDay(first)}`,
      note: n === 1 ? what : `${n} días sin confirmar: ${what}`,
    };
  }
  const rejected = pending.rejected[0];
  if (rejected) {
    return {
      day: rejected,
      label: `Revisar el ${formatWeekdayDay(rejected)}`,
      note: "Redmine no aceptó parte de sus horas.",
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

/** «Tus issues, del 30 de noviembre a hoy» (o «Issues, …» en Issues y en la semana de otra persona). */
export const issuesTitle = (
  from: IsoDay,
  to: IsoDay,
  today: IsoDay,
  what = "Tus issues",
): string => {
  const f = parseIsoDay(from);
  const t = parseIsoDay(to);
  const end = to === today ? "hoy" : `el ${t.day} de ${monthName(t.month)}`;
  return `${what}, del ${f.day} de ${monthName(f.month)} a ${end}`;
};

export { type Axis, axis, type Bar, bars, baseline } from "../components/issue-trace.ts";

/** Debajo del título: «picking #142, Feature». */
export const issueMeta = (i: Pick<WeekIssue, "repository" | "number" | "type">): string =>
  `${i.repository.split("/").pop() ?? i.repository} #${i.number}, ${i.type ?? "Sin tipo"}`;

export const groupTotal = (items: readonly WeekIssue[]): string => formatEuro(sum(items));
