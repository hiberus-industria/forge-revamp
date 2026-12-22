// Ficha de la issue (09 § Pantallas, visual-direction § Ficha de la issue), sin React: miga,
// entradilla, el trazo grande y las cifras frente a lo normal. Todo lo normal viene de la API.
import type { components } from "../api/schema.gen.ts";
import { madridDay } from "../components/issue-trace.ts";
import {
  addIsoDays,
  formatEuro,
  formatEuros,
  formatHours,
  formatNumber,
  formatWeekdayDay,
  type IsoDay,
} from "../locale.ts";
import { repoName, toolName } from "./timesheet-model.ts";

export type WorkUnitSheet = components["schemas"]["WorkUnitSheet"];
type Session = WorkUnitSheet["sessions"][number];

/** Bajo el título: «Feature, auth, entregada el viernes 18». */
export const sheetContext = (sheet: WorkUnitSheet): string => {
  const state =
    sheet.state === "open"
      ? "en curso"
      : sheet.delivered && sheet.closedAt
        ? `entregada el ${formatWeekdayDay(madridDay(sheet.closedAt))}`
        : "cerrada sin completar";
  return [sheet.type ?? "Sin tipo", ...sheet.labels, state].join(", ");
};

/** Su nombre corto, en la barra: «osiris-platform #1150». */
export const sheetName = (sheet: Pick<WorkUnitSheet, "repository" | "number">): string =>
  `${repoName(sheet.repository)} #${sheet.number}`;

/** A dónde se imputa: cliente, proyecto y tarea de Redmine; lo que falte, no sale. */
export const placement = (sheet: WorkUnitSheet): { label: string; value: string }[] => {
  const p = sheet.placement;
  const code = p?.chargeCode;
  return [
    { label: "Cliente", value: p?.client?.name },
    { label: "Proyecto", value: p?.project?.name },
    {
      label: "Tarea",
      value: code ? `${code.number ? `#${code.number} ` : ""}${code.name}` : "Sin tarea",
    },
  ].flatMap(({ label, value }) => (value ? [{ label, value }] : []));
};

const days = (n: number): string => {
  const d = Math.round(n);
  return d === 1 ? "1 día" : `${d} días`;
};

/** Enlace a la issue en GitHub (el repo canónico es `github.com/org/repo`). */
export const githubUrl = (sheet: Pick<WorkUnitSheet, "repository" | "number">): string =>
  `https://${sheet.repository}/issues/${sheet.number}`;

// ---- El trazo grande: un día por columna, con los hitos rotulados.

export interface ChartBar {
  readonly id: string;
  readonly index: number;
  readonly height: number;
  readonly highContext: boolean;
  readonly label: string;
}

export interface ChartEvent {
  readonly index: number;
  readonly kind: "ready" | "review" | "ci" | "merge";
  readonly label: string;
  /** «jueves 17», para la lista de hitos. */
  readonly when: string;
}

export interface Chart {
  readonly days: readonly IsoDay[];
  readonly bars: readonly ChartBar[];
  readonly events: readonly ChartEvent[];
  /** La banda de lo normal de su tipo (11 § 3), si hay referencia. */
  readonly band: { readonly from: number; readonly to: number } | null;
  /** Lo que costó la sesión más cara: la escala del dibujo, en euros. */
  readonly top: number;
}

/** Como mucho, dos meses de columnas: lo más reciente. */
const MAX_DAYS = 62;

const ordinal = (n: number): string => `${n}.ª`;

export const sessionLabel = (s: Session): string =>
  `${formatWeekdayDay(madridDay(s.firstIssueAt))}, ${toolName(s.toolKind)}, ${formatEuros(s.issueCostEur)}`;

export const chart = (sheet: WorkUnitSheet): Chart | null => {
  const sessionDays = sheet.sessions.map((s) => madridDay(s.firstIssueAt));
  const prs = sheet.changeRequests;
  const instants = [
    ...prs.flatMap((cr) => [cr.readyAt, cr.mergedAt, cr.ciRedAt, ...cr.reviewedAt]),
  ].flatMap((at) => (at ? [madridDay(at)] : []));
  const all = [...sessionDays, ...instants].sort();
  const first = all[0];
  if (!first) return null;
  const last = sheet.state === "open" ? sheet.today : (all.at(-1) as IsoDay);
  let from = first;
  if (Math.round((Date.parse(last) - Date.parse(from)) / 86_400_000) >= MAX_DAYS) {
    from = addIsoDays(last, -(MAX_DAYS - 1));
  }
  const days: IsoDay[] = [];
  for (let d = from; d <= last; d = addIsoDays(d, 1)) days.push(d);
  const index = new Map(days.map((d, i) => [d, i]));
  const max = Math.max(0, ...sheet.sessions.map((s) => Number(s.issueCostEur)));
  const bars = sheet.sessions.flatMap((s) => {
    const i = index.get(madridDay(s.firstIssueAt));
    if (i === undefined) return [];
    return [
      {
        id: s.id,
        index: i,
        height: max > 0 ? Number(s.issueCostEur) / max : 0,
        highContext: s.highContext,
        label: sessionLabel(s),
      },
    ];
  });
  const several = prs.length > 1;
  const events: ChartEvent[] = [];
  const push = (at: string | null, kind: ChartEvent["kind"], label: string) => {
    if (!at) return;
    const day = madridDay(at);
    const i = index.get(day);
    if (i !== undefined) events.push({ index: i, kind, label, when: formatWeekdayDay(day) });
  };
  let review = 0;
  for (const cr of prs) {
    push(cr.readyAt, "ready", several ? `PR #${cr.number} lista` : "PR lista");
    // Una raya por día con revisiones: «1.ª revisión», «2.ª revisión»…
    const reviewDays = [...new Set(cr.reviewedAt.map(madridDay))];
    for (const d of reviewDays) {
      review += 1;
      push(`${d}T12:00:00Z`, "review", `${ordinal(review)} revisión`);
    }
    push(cr.ciRedAt, "ci", "CI en rojo");
    push(cr.mergedAt, "merge", several ? `Merge de la PR #${cr.number}` : "Merge");
  }
  const median = sheet.measures.durationDays.normal.median;
  const start = bars.length > 0 ? Math.min(...bars.map((b) => b.index)) : 0;
  const band =
    median !== null && median > 0
      ? { from: start, to: Math.min(days.length - 1, start + Math.max(1, Math.round(median)) - 1) }
      : null;
  events.sort((a, b) => a.index - b.index);
  return { days, bars, events, band, top: max };
};

// ---- Frente a una <tipo> normal (11 § 3).

const pct = (n: number): string => `${Math.round(n)} %`;

const hours = (h: number): string => (h >= 48 ? days(h / 24) : `${Math.round(h)} h`);

/** Cómo se escribe cada medida, con su unidad. */
const MEASURE_FORMAT: Record<keyof WorkUnitSheet["measures"], (v: number) => string> = {
  cost: formatEuro,
  durationDays: days,
  reviewRounds: (v) => formatNumber(Math.round(v * 10) / 10),
  peakContextPct: pct,
  userTurns: (v) => formatNumber(Math.round(v)),
  cacheRate: (v) => pct(v * 100),
  subagentShare: (v) => pct(v * 100),
  readyToMergeHours: hours,
};

/** Una fila de «Frente a lo normal»: la cifra de esta issue y la de una normal de su tipo. */
export interface MeasureRow {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  /** Nulo sin referencia (invariante 11). */
  readonly normal: string | null;
  readonly red: boolean;
}

const MEASURES: readonly [keyof WorkUnitSheet["measures"], string][] = [
  ["cost", "Coste de IA"],
  ["durationDays", "Rama a merge"],
  ["reviewRounds", "Rondas"],
  ["readyToMergeHours", "Lista a merge"],
  ["peakContextPct", "Contexto máx."],
  ["userTurns", "Turnos"],
  ["cacheRate", "Caché"],
  ["subagentShare", "Subagentes"],
];

/** Las medidas de la issue frente a lo normal de su tipo; las que no tiene (sin merge…), fuera. */
export const measureRows = (sheet: WorkUnitSheet): MeasureRow[] => {
  const rows = MEASURES.flatMap(([key, label]): MeasureRow[] => {
    const m = sheet.measures[key];
    if (m.value === null) return [];
    const normal = m.normal.median;
    return [
      {
        key,
        label,
        value: MEASURE_FORMAT[key](m.value),
        normal: normal === null ? null : MEASURE_FORMAT[key](normal),
        red: m.red,
      },
    ];
  });
  const h = sheet.hours;
  if (h.redmineHours === null) return rows;
  return [
    ...rows,
    {
      key: "hours",
      label: "Horas",
      value: formatHours(h.redmineHours),
      normal: h.estimatedHours === null ? null : `${formatHours(h.estimatedHours)} est.`,
      red: h.overEstimate,
    },
  ];
};

const EFFORT: Record<string, string> = {
  low: "bajo",
  medium: "medio",
  high: "alto",
  max: "máximo",
};

type Mix = WorkUnitSheet["models"][number];

/** Un modelo y lo que costó en la issue, con todos sus esfuerzos juntos. */
export interface ModelCost {
  readonly key: string;
  readonly name: string;
  readonly cost: number;
  /** 0–1 del coste de la issue. */
  readonly share: number;
}

/** Los modelos de más a menos coste; a partir del cuarto, en «Otros N modelos». */
export const modelCosts = (models: readonly Mix[], named = 4): ModelCost[] => {
  const totals = new Map<string, number>();
  for (const m of models) {
    const name = m.modelName ?? m.modelId ?? "Modelo sin identificar";
    totals.set(name, (totals.get(name) ?? 0) + Number(m.costEur));
  }
  const total = [...totals.values()].reduce((a, b) => a + b, 0);
  const ranked = [...totals].sort((a, b) => b[1] - a[1]);
  const share = (cost: number) => (total > 0 ? cost / total : 0);
  // Uno solo de más no se agrupa: ocuparía lo mismo que su nombre.
  const cut = ranked.length > named + 1 ? named : ranked.length;
  const rest = ranked.slice(cut);
  const list = ranked
    .slice(0, cut)
    .map(([name, cost]) => ({ key: name, name, cost, share: share(cost) }));
  if (rest.length === 0) return list;
  const cost = rest.reduce((a, [, c]) => a + c, 0);
  return [...list, { key: "*", name: `Otros ${rest.length} modelos`, cost, share: share(cost) }];
};

/** «alto 58 %, máximo 21 %, sin dato 21 %»: en qué esfuerzo se fue el coste. */
export const effortText = (models: readonly Mix[]): string => {
  const total = models.reduce((a, m) => a + Number(m.costEur), 0);
  if (total <= 0) return "Sin datos";
  const share = (effort: string | null) =>
    models.filter((m) => m.effort === effort).reduce((a, m) => a + Number(m.costEur), 0) / total;
  const parts = [...Object.entries(EFFORT).reverse(), [null, "sin dato"] as const].flatMap(
    ([key, name]) => {
      const n = Math.round(share(key) * 100);
      return n > 0 ? [`${name} ${n}\u00a0%`] : [];
    },
  );
  return parts.join(", ");
};

/** «+1.240 −310 líneas en 18 ficheros». */
export const prSize = (cr: WorkUnitSheet["changeRequests"][number]): string => {
  if (cr.additions === null || cr.deletions === null) return "Tamaño sin datos";
  const files = cr.changedFiles === null ? "" : ` en ${formatNumber(cr.changedFiles)} ficheros`;
  return `+${formatNumber(cr.additions)} −${formatNumber(cr.deletions)} líneas${files}`;
};

/** Fila de la tabla de sesiones: el día solo en la primera sesión de cada día. */
export const sessionDay = (
  sessions: readonly Session[],
  i: number,
  text: (day: IsoDay) => string = formatWeekdayDay,
): string => {
  const day = madridDay((sessions[i] as Session).firstIssueAt);
  const prev = i > 0 ? madridDay((sessions[i - 1] as Session).firstIssueAt) : null;
  return day === prev ? "" : text(day);
};

/** «212 llamadas»: lo que dice la fila en móvil. */
export const sessionCalls = (s: Session): string =>
  `${formatNumber(s.issueCalls)} ${s.issueCalls === 1 ? "llamada" : "llamadas"}`;

export const contextText = (s: Session): string =>
  s.peakContextPct === null ? "—" : `${Math.round(s.peakContextPct)}\u00a0%`;
