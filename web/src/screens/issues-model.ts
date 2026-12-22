// Issues (09 § Pantallas, visual-direction § Issues), sin React: titular, entradilla, grupos y
// metadatos de cada fila. Lo normal, «veces lo normal» y las notas ya vienen calculados de la API.
import type { components } from "../api/schema.gen.ts";
import type { TraceItem } from "../components/issue-trace.ts";
import { formatEuro, monthName } from "../locale.ts";
import { issueMeta } from "./home-issues.ts";
import { personLabel, sumEuros } from "./work-unit-text.ts";

export type WorkItemsList = components["schemas"]["WorkItemsList"];
export type WorkItemRow = WorkItemsList["items"][number];
export type Scope = "mine" | "team";

const capital = (s: string): string => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

const monthOf = (period: string): string => monthName(Number(period.slice(5, 7)));

/** Línea de contexto: «Diciembre». */
export const issuesContext = (list: Pick<WorkItemsList, "from">): string =>
  capital(monthOf(list.from));

/** Titular (11 § 5): «9 issues, 3 en curso y 6 entregadas». */
export const issuesTitle = (list: WorkItemsList): string => {
  const n = list.items.length;
  if (n === 0) return "Sin issues este mes";
  const parts = [
    list.inProgress > 0 ? `${list.inProgress} en curso` : null,
    list.delivered > 0
      ? `${list.delivered} ${list.delivered === 1 ? "entregada" : "entregadas"}`
      : null,
  ].filter((x) => x !== null);
  return `${n === 1 ? "Una issue" : `${n} issues`}, ${parts.join(" y ")}`;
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

/** Grupos de la hoja: «En curso» y «Entregadas». */
export const issueGroups = (list: WorkItemsList, scope: Scope) => {
  const shown = (i: WorkItemRow) => cost(i, scope);
  const ongoing = list.items.filter((i) => !i.delivered);
  const delivered = list.items.filter((i) => i.delivered);
  return [
    {
      label: "En curso",
      sum: formatEuro(sumEuros(ongoing.map(shown))),
      items: ongoing,
    },
    {
      label: "Entregadas",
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
