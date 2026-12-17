// Ficha de la issue (09 § Pantallas, visual-direction § Ficha de la issue), sin React: miga,
// entradilla, el trazo grande y las cifras frente a lo normal. Todo lo normal viene de la API.
import type { components } from "../api/schema.gen.ts";
import { madridDay } from "../components/issue-trace.ts";
import {
  addIsoDays,
  formatEuro,
  formatEuros,
  formatHours,
  formatMinutes,
  formatNumber,
  formatWeekdayDay,
  type IsoDay,
  monthName,
  parseIsoDay,
} from "../locale.ts";
import { toolName } from "./timesheet-model.ts";
import { noteFact } from "./work-unit-text.ts";

export type WorkUnitSheet = components["schemas"]["WorkUnitSheet"];
export type Measured = components["schemas"]["Measured"];
type Session = WorkUnitSheet["sessions"][number];

/** Miga: «Acme › Picking › Redmine #4821 Login»; sin tarea, «Issues». */
export const crumb = (sheet: WorkUnitSheet): string => {
  const p = sheet.placement;
  const task = p?.chargeCode
    ? `Redmine ${p.chargeCode.number ? `#${p.chargeCode.number} ` : ""}${p.chargeCode.name}`
    : null;
  const parts = [p?.client?.name, p?.project?.name, task].filter(
    (x): x is string => typeof x === "string",
  );
  return parts.length > 0 ? parts.join(" › ") : "Issues";
};

const days = (n: number): string => {
  const d = Math.round(n);
  return d === 1 ? "1 día" : `${d} días`;
};

/**
 * Entradilla (11 § 5): «31,40 € en 7 días. Una Feature normal cuesta 9,80 € y tarda 4 días.» y el
 * hecho de su nota. Sin referencia: «Aún no hay 10 Feature entregadas para comparar.».
 */
export const sheetLead = (sheet: WorkUnitSheet): string => {
  const { cost, durationDays } = sheet.measures;
  const spent = formatEuros(sheet.costEur);
  const first =
    durationDays.value !== null
      ? `${spent} en ${days(durationDays.value)}${sheet.delivered ? "" : " hasta hoy"}.`
      : `${spent}${sheet.state === "open" ? " hasta hoy" : ""}.`;
  let normal: string;
  if (!sheet.type) normal = "Sin tipo, no hay con qué comparar.";
  else if (cost.normal.median === null)
    normal = `Aún no hay 10 ${sheet.type} entregadas para comparar.`;
  else {
    const lasts =
      durationDays.normal.median !== null ? ` y tarda ${days(durationDays.normal.median)}` : "";
    normal = `Una ${sheet.type} normal cuesta ${formatEuro(cost.normal.median)}${lasts}.`;
  }
  const fact = sheet.note ? ` ${noteFact(sheet.note)}` : "";
  return `${first} ${normal}${fact}`;
};

/** Debajo del título: repo y número, tipo, etiquetas y estado. */
export const sheetMeta = (sheet: WorkUnitSheet): string[] => {
  const repo = `${sheet.repository.split("/").pop() ?? sheet.repository} #${sheet.number}`;
  const state =
    sheet.state === "open"
      ? "En curso"
      : sheet.delivered && sheet.closedAt
        ? `Entregada el ${formatWeekdayDay(madridDay(sheet.closedAt))}`
        : "Cerrada sin completar";
  return [repo, sheet.type ?? "Sin tipo", sheet.labels.join(", "), state].filter(Boolean);
};

/** Enlace a la issue en GitHub (el repo canónico es `github.com/org/repo`). */
export const githubUrl = (sheet: Pick<WorkUnitSheet, "repository" | "number">): string =>
  `https://${sheet.repository}/issues/${sheet.number}`;

// ---- El trazo grande: un día por columna, con los hitos rotulados.

export interface ChartBar {
  readonly id: string;
  readonly index: number;
  readonly stack: number;
  readonly height: number;
  readonly highContext: boolean;
  readonly label: string;
}

export interface ChartEvent {
  readonly index: number;
  readonly kind: "ready" | "review" | "ci" | "merge";
  readonly label: string;
}

export interface Chart {
  readonly days: readonly IsoDay[];
  readonly bars: readonly ChartBar[];
  readonly events: readonly ChartEvent[];
  /** La banda de lo normal de su tipo (11 § 3), si hay referencia. */
  readonly band: { readonly from: number; readonly to: number } | null;
  /** Hasta dónde llega la línea base (la última sesión, el merge o hoy). */
  readonly end: number;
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
  const stacked = new Map<number, number>();
  const bars = sheet.sessions.flatMap((s) => {
    const i = index.get(madridDay(s.firstIssueAt));
    if (i === undefined) return [];
    const stack = stacked.get(i) ?? 0;
    stacked.set(i, stack + 1);
    return [
      {
        id: s.id,
        index: i,
        stack,
        height: max > 0 ? Math.sqrt(Number(s.issueCostEur) / max) : 0,
        highContext: s.highContext,
        label: sessionLabel(s),
      },
    ];
  });
  const several = prs.length > 1;
  const events: ChartEvent[] = [];
  const push = (at: string | null, kind: ChartEvent["kind"], label: string) => {
    const i = at ? index.get(madridDay(at)) : undefined;
    if (i !== undefined) events.push({ index: i, kind, label });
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
    push(cr.mergedAt, "merge", "merge");
  }
  const median = sheet.measures.durationDays.normal.median;
  const start = bars.length > 0 ? Math.min(...bars.map((b) => b.index)) : 0;
  const band =
    median !== null && median > 0
      ? { from: start, to: Math.min(days.length - 1, start + Math.max(1, Math.round(median)) - 1) }
      : null;
  return { days, bars, events, band, end: days.length - 1 };
};

/** «Sesiones e hitos, del 9 al 16 de diciembre». */
export const chartTitle = (c: Chart): string => {
  const f = parseIsoDay(c.days[0] as IsoDay);
  const t = parseIsoDay(c.days.at(-1) as IsoDay);
  const from = f.month === t.month ? `${f.day}` : `${f.day} de ${monthName(f.month)}`;
  return c.days.length === 1
    ? `Sesiones e hitos, el ${t.day} de ${monthName(t.month)}`
    : `Sesiones e hitos, del ${from} al ${t.day} de ${monthName(t.month)}`;
};

// ---- Frente a una <tipo> normal (11 § 3).

const pct = (n: number): string => `${Math.round(n)} %`;

const hours = (h: number): string => (h >= 48 ? days(h / 24) : `${Math.round(h)} h`);

/** Cómo se escribe cada medida (con su unidad) y su valor como número de la barra. */
export const MEASURE_FORMAT: Record<keyof WorkUnitSheet["measures"], (v: number) => string> = {
  cost: (v) => formatEuro(v),
  durationDays: days,
  reviewRounds: (v) => formatNumber(Math.round(v * 10) / 10),
  peakContextPct: pct,
  userTurns: (v) => formatNumber(Math.round(v)),
  cacheRate: (v) => pct(v * 100),
  subagentShare: (v) => pct(v * 100),
  readyToMergeHours: hours,
};

/** «lo normal: 9,80 €», o «sin referencia» (invariante 11). */
export const normalText = (
  key: keyof WorkUnitSheet["measures"],
  m: Measured,
  prefix = "lo normal",
): string =>
  m.normal.median === null
    ? "sin referencia"
    : `${prefix}: ${MEASURE_FORMAT[key](m.normal.median)}`;

/** Barra con referencia (DESIGN.md › Components): valor y raya de lo normal en la misma escala. */
export const measureBar = (m: Measured): { value: number; normal: number } | null => {
  // Sin lo normal no hay con qué comparar: una barra sola no explica nada (invariante 11).
  if (m.value === null || m.normal.median === null) return null;
  const scale = Math.max(m.value, m.normal.median) * 1.15;
  if (scale <= 0) return null;
  return { value: m.value / scale, normal: m.normal.median / scale };
};

/** Horas en Redmine frente a las estimadas (D181): solo si la tarea es de esta issue. */
export const hoursFigure = (
  h: WorkUnitSheet["hours"],
): { value: string; sub: string; red: boolean } => {
  if (h.redmineHours === null) {
    return {
      value: "Sin horas",
      sub:
        h.forgeMinutes !== null
          ? `en Forge: ${formatMinutes(Math.round(h.forgeMinutes))}`
          : "Solo si la tarea es de esta issue",
      red: false,
    };
  }
  return {
    value: formatHours(h.redmineHours),
    sub:
      h.estimatedHours !== null ? `estimadas: ${formatHours(h.estimatedHours)}` : "sin estimación",
    red: h.overEstimate,
  };
};

const EFFORT: Record<string, string> = {
  low: "bajo",
  medium: "medio",
  high: "alto",
  max: "máximo",
};

/** «Sonnet 5.5, alto»: el modelo y el esfuerzo de cada parte del coste. */
export const modelLabel = (m: WorkUnitSheet["models"][number]): string => {
  const name = m.modelName ?? m.modelId ?? "Modelo sin identificar";
  return m.effort ? `${name}, ${EFFORT[m.effort] ?? m.effort}` : name;
};

/** «+1.240 −310 líneas en 18 ficheros». */
export const prSize = (cr: WorkUnitSheet["changeRequests"][number]): string => {
  if (cr.additions === null || cr.deletions === null) return "Tamaño sin datos";
  const files = cr.changedFiles === null ? "" : ` en ${formatNumber(cr.changedFiles)} ficheros`;
  return `+${formatNumber(cr.additions)} −${formatNumber(cr.deletions)} líneas${files}`;
};

/** Fila de la tabla de sesiones: el día solo en la primera sesión de cada día. */
export const sessionDay = (sessions: readonly Session[], i: number): string => {
  const day = madridDay((sessions[i] as Session).firstIssueAt);
  const prev = i > 0 ? madridDay((sessions[i - 1] as Session).firstIssueAt) : null;
  return day === prev ? "" : formatWeekdayDay(day);
};

/** «212 llamadas, 2 compactaciones». */
export const sessionCalls = (s: Session): string => {
  const calls = `${formatNumber(s.issueCalls)} ${s.issueCalls === 1 ? "llamada" : "llamadas"}`;
  if (s.compactions === 0) return calls;
  return `${calls}, ${s.compactions} ${s.compactions === 1 ? "compactación" : "compactaciones"}`;
};
