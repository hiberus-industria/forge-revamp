// Issues (09 § Pantallas, visual-direction § Issues), sin React: titular, entradilla, grupos y
// metadatos de cada fila. Lo normal, «veces lo normal» y las notas ya vienen calculados de la API.
import type { components } from "../api/schema.gen.ts";
import type { TraceItem } from "../components/issue-trace.ts";
import { formatEuro, monthName } from "../locale.ts";
import { sumEuros } from "./work-unit-text.ts";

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

/** El orden dentro de cada grupo; sin elegir, lo más reciente primero. */
export type IssueSort = "recent" | "cost" | "normal" | "sessions";

export const SORTS: readonly { id: IssueSort; label: string }[] = [
  { id: "recent", label: "Más recientes" },
  { id: "cost", label: "Más coste" },
  { id: "normal", label: "Más veces lo normal" },
  { id: "sessions", label: "Más sesiones" },
];

const sorted = (
  items: readonly WorkItemRow[],
  sort: IssueSort,
  scope: Scope,
): readonly WorkItemRow[] => {
  const by: Record<IssueSort, (i: WorkItemRow) => number> = {
    // Las entregadas, por su fecha de entrega; las que están en curso, por su último uso.
    recent: (i) => Date.parse((i.delivered ? i.closedAt : null) ?? i.lastUseAt),
    cost: (i) => Number(cost(i, scope)),
    normal: (i) => i.timesNormal ?? -1,
    sessions: (i) => i.trace.length,
  };
  return [...items].sort((a, b) => by[sort](b) - by[sort](a));
};

/** Grupos de la hoja: «En curso» y «Entregadas». */
export const issueGroups = (list: WorkItemsList, scope: Scope, sort: IssueSort = "recent") => {
  const shown = (i: WorkItemRow) => cost(i, scope);
  const ongoing = list.items.filter((i) => !i.delivered);
  const delivered = list.items.filter((i) => i.delivered);
  return [
    {
      label: "En curso",
      sum: formatEuro(sumEuros(ongoing.map(shown))),
      items: sorted(ongoing, sort, scope),
    },
    {
      label: "Entregadas",
      sum: formatEuro(sumEuros(delivered.map(shown))),
      items: sorted(delivered, sort, scope),
    },
  ].filter((g) => g.items.length > 0);
};

/** En «Mías», la parte de quien mira (D180); en «Todo el equipo», el coste de la issue. */
export const cost = (row: WorkItemRow, scope: Scope): string =>
  scope === "mine" && row.myCostEur !== null ? row.myCostEur : row.costEur;

/** «Sin tipo» para el tipo vacío (D93). */
export const typeLabel = (type: string | null): string => type ?? "Sin tipo";
