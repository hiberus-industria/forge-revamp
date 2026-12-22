// Issues (09 § Pantallas, visual-direction § Issues), sin React: titular, entradilla, grupos y
// metadatos de cada fila. Lo normal, «veces lo normal» y las notas ya vienen calculados de la API.
import type { components } from "../api/schema.gen.ts";
import type { TraceItem } from "../components/issue-trace.ts";
import { formatEuro, formatWeekdayDay, monthName } from "../locale.ts";
import { issueMeta } from "./home-issues.ts";
import { personLabel, sumEuros, timesNormal } from "./work-unit-text.ts";

export type WorkItemsList = components["schemas"]["WorkItemsList"];
export type WorkItemRow = WorkItemsList["items"][number];
export type Scope = "mine" | "team";

const capital = (s: string): string => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

const monthOf = (period: string): string => monthName(Number(period.slice(5, 7)));

/** Línea de contexto: «Diciembre, hasta el viernes 18» (el mes en curso) o «Noviembre». */
export const issuesContext = (list: Pick<WorkItemsList, "from" | "today">): string => {
  const month = capital(monthOf(list.from));
  return list.today.startsWith(list.from)
    ? `${month}, hasta el ${formatWeekdayDay(list.today)}`
    : month;
};

const issues = (n: number): string => (n === 1 ? "una issue" : `${n} issues`);

/** Titular (11 § 5): «Llevas 9 issues en diciembre: 3 en curso y 6 entregadas.» o el del equipo. */
export const issuesTitle = (list: WorkItemsList, scope: Scope): string => {
  const month = monthOf(list.from);
  const n = list.items.length;
  if (scope === "team") {
    return n === 0
      ? `El equipo aún no lleva issues en ${month}.`
      : `El equipo lleva ${issues(n)} en ${month}.`;
  }
  if (n === 0) return `Aún no llevas issues en ${month}.`;
  const ongoing = list.inProgress === 1 ? "una en curso" : `${list.inProgress} en curso`;
  const delivered = list.delivered === 1 ? "una entregada" : `${list.delivered} entregadas`;
  return `Llevas ${issues(n)} en ${month}: ${ongoing} y ${delivered}.`;
};

/**
 * Entradilla (11 § 5): la issue más cara frente a lo normal, si es una issue cara (R5): «Diseño de la
 * SPA ya cuesta 3,9 veces lo normal de una Feature y sigue abierta.».
 */
export const issuesLead = (items: readonly WorkItemRow[]): string | null => {
  const top = items
    .filter((i) => i.expensive && i.timesNormal !== null && i.type)
    .reduce<WorkItemRow | null>(
      (best, i) => (best === null || (i.timesNormal ?? 0) > (best.timesNormal ?? 0) ? i : best),
      null,
    );
  if (!top || top.timesNormal === null) return null;
  const open = !top.delivered;
  return `${top.title} ${open ? "ya cuesta" : "costó"} ${timesNormal(top.timesNormal)} de una ${top.type}${open ? " y sigue abierta" : ""}.`;
};

/** Lo que el trazo necesita de una fila. */
export const traceItem = (row: WorkItemRow): TraceItem => ({
  id: row.id,
  delivered: row.delivered,
  sessions: row.trace,
  unit: {
    totalCostEur: row.totalCostEur,
    milestones: row.milestones,
    normal: row.normal,
    timesNormal: row.timesNormal,
    expensive: row.expensive,
    note: row.note,
  },
});

/** Grupos de la hoja: «En curso» (hasta hoy) y «Entregadas en diciembre». */
export const issueGroups = (list: WorkItemsList, scope: Scope) => {
  const shown = (i: WorkItemRow) => cost(i, scope);
  const ongoing = list.items.filter((i) => !i.delivered);
  const delivered = list.items.filter((i) => i.delivered);
  const month = list.from === list.to ? monthOf(list.from) : "el periodo";
  return [
    {
      label: "En curso",
      sum: `${formatEuro(sumEuros(ongoing.map(shown)))} hasta hoy`,
      items: ongoing,
    },
    {
      label: `Entregadas en ${month}`,
      sum: formatEuro(sumEuros(delivered.map(shown))),
      items: delivered,
    },
  ].filter((g) => g.items.length > 0);
};

/** En «Mías», la parte de quien mira (D180); en «Todo el equipo», el coste de la issue. */
export const cost = (row: WorkItemRow, scope: Scope): string =>
  scope === "mine" && row.myCostEur !== null ? row.myCostEur : row.costEur;

/** «Tú, picking #142, Feature» en «Todo el equipo»; en «Mías», sin la persona. */
export const rowMeta = (row: WorkItemRow, scope: Scope): string => {
  const meta = issueMeta(row);
  if (scope === "mine") return meta;
  const who = personLabel(row.persons);
  return who ? `${who}, ${meta}` : meta;
};

/** «Sin tipo» para el tipo vacío (D93). */
export const typeLabel = (type: string | null): string => type ?? "Sin tipo";
