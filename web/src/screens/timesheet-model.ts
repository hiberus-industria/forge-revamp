// «Horas» (05 § Revisión diaria, visual-direction § Horas): los textos y cálculos de la pantalla,
// sin React, para probarlos solos.
import type { ProblemType } from "../api/client.ts";
import type { components } from "../api/schema.gen.ts";
import {
  addIsoDays,
  formatHours,
  formatMinutes,
  type IsoDay,
  mondayOf,
  parseIsoDay,
  weekdayName,
} from "../locale.ts";

export type TimesheetDay = components["schemas"]["TimesheetDay"];
export type DaySummary = components["schemas"]["TimesheetDaySummary"];
export type Line = TimesheetDay["lines"][number];
export type Origin = Line["origins"][number];
export type Group = TimesheetDay["unassigned"]["groups"][number];
export type LineExport = NonNullable<Line["export"]>;
export type WorkItemLabel = components["schemas"]["WorkItemLabel"];
export type ChargeCodeLabel = components["schemas"]["ChargeCodeLabel"];
export type AssignTargetItem = components["schemas"]["AssignTargetItem"];
export type RedmineKey = components["schemas"]["RedmineKey"];

/** El paso de las horas: 15 min (D71). */
export const STEP = 15;

const TOOLS: Record<string, string> = {
  claude_code: "Claude Code",
  copilot_cli: "Copilot CLI",
  copilot_vscode: "Copilot en VS Code",
  opencode: "opencode",
  codex: "Codex",
};

/** Nombre de la herramienta para la UI; las desconocidas, tal cual. */
const capital = (s: string): string => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

export const toolName = (kind: string): string => TOOLS[kind] ?? kind;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** `github.com/hiberus/picking` → `picking`. */
export const repoName = (canonical: string): string => canonical.split("/").pop() ?? canonical;

/** «#4902 Diseño de la SPA». */
export const chargeCodeTitle = (c: ChargeCodeLabel): string =>
  c.number ? `#${c.number} ${c.name}` : c.name;

/**
 * El día que abre la pantalla sin `?day`: el más antiguo de la semana sin confirmar y ya pasado;
 * si no hay, hoy.
 */
export const defaultDay = (today: IsoDay, days: readonly DaySummary[]): IsoDay =>
  days.find((d) => d.status === "open" && d.day < today && d.day >= mondayOf(today))?.day ?? today;

/** Bajo el título: el estado del día en palabras (un estado confirmado cambia también el texto). */
export const dayStatus = (day: TimesheetDay, key: KeyState): string => {
  if (day.uses === 0) return "Sin uso de IA";
  if (day.status === "open") return day.periodClosed ? "Mes cerrado" : "Sin confirmar";
  switch (day.export) {
    case "sent":
      return "Confirmado y enviado a Redmine";
    case "failed":
      return "Confirmado, pero Redmine no aceptó parte de las horas";
    case "pending":
      if (waitsForKey(key)) return "Confirmado, a la espera de tu clave de Redmine";
      return key === "ok" ? "Confirmado, enviando a Redmine…" : "Confirmado";
    case "retrying":
      return waitsForKey(key)
        ? "Confirmado, a la espera de tu clave de Redmine"
        : "Confirmado, reintentando el envío a Redmine";
    case "none":
      return "Confirmado";
  }
};

/**
 * Estado de la clave de Redmine para «Horas» y Ajustes (D162). `unavailable` es solo que este Forge
 * no tiene Redmine, y lo dice el `type` del error: otro 503 no habla de Redmine (D216).
 */
export type KeyState = "ok" | "missing" | "invalid" | "unavailable";

/** Sin una clave que valga no se envía ni se repite nada: las horas esperan a la persona. */
const waitsForKey = (key: KeyState): boolean => key === "missing" || key === "invalid";

export const keyState = (
  key: RedmineKey | null | undefined,
  problem: ProblemType | null,
): KeyState => {
  if (problem === "urn:forge:tracker-not-configured") return "unavailable";
  if (key === undefined) return "ok"; // cargando o sin poder leerla: no se avisa de nada
  if (key === null) return "missing";
  return key.invalid ? "invalid" : "ok";
};

/** De dónde viene una línea (D71), en su columna: la issue, `forge use` o a mano. */
export const originText = (o: Origin): string => {
  const issue = o.workItem ? `issue #${o.workItem.number}` : null;
  switch (o.source) {
    case "work_item":
      return issue ? capital(issue) : "Su issue";
    case "active_context":
      return issue ? `forge use, ${issue}` : "forge use";
    case "manual":
      return issue ? `A mano, ${issue}` : "A mano";
  }
};

export const lineOrigins = (line: Line): string => line.origins.map(originText).join("; ");

/** Usos asignados a mano de la línea: si hay, se puede deshacer (D158). */
export const hasManual = (line: Line): boolean =>
  line.origins.some((o) => o.manualUsageEventIds.length > 0);

/**
 * Por qué no se envió una línea confirmada (D160); nada si ya está enviada, en cola o a la espera de
 * la clave: eso lo dice el estado del día. `rejected`: Redmine no la acepta y toca corregirla; si no, Forge la repite solo.
 */
export const lineExportNote = (
  e: Line["export"],
  key: KeyState,
): { readonly rejected: boolean; readonly text: string } | null => {
  if (e?.status !== "failed") return null;
  if (e.errorKind === "rejected") {
    const why = e.error ? `: ${e.error}` : "";
    return {
      rejected: true,
      text: `Redmine no la acepta${why}. Reabre el día para corregirla.`,
    };
  }
  return waitsForKey(key)
    ? null
    : { rejected: false, text: "No se pudo enviar. Forge lo reintenta cada hora." };
};

/** Nombre del grupo «Sin tarea»: la rama, la carpeta o «Sin carpeta». */
export const groupLabel = (g: Group): string => {
  if (g.kind === "branch") return g.branch ?? "sin rama";
  if (g.kind === "folder") return g.path ?? "sin carpeta";
  return "Sin carpeta";
};

/** Debajo del nombre: «picking, opencode». */
export const groupDetail = (g: Group): string => {
  const where = g.kind === "branch" && g.repository ? `${repoName(g.repository)}, ` : "";
  return `${where}${g.tools.map((t) => toolName(t.toolKind)).join(" y ")}`;
};

const CHARGE_CODE_ERRORS: Record<NonNullable<WorkItemLabel["chargeCodeError"]>, string> = {
  not_found: "su campo «Redmine» no es una tarea que Forge conozca",
  closed: "su tarea está cerrada",
  unknown_project: "su tarea es de un proyecto que no está en Forge",
  conflict: "su campo «Redmine» tiene dos valores",
};

/** D67: por qué una issue no da tarea («la issue #56 no tiene tarea Redmine: …»). */
export const chargeCodeWarning = (w: WorkItemLabel): string => {
  const why = w.chargeCodeError
    ? CHARGE_CODE_ERRORS[w.chargeCodeError]
    : "su campo «Redmine» está vacío";
  return `la issue #${w.number} no tiene tarea Redmine: ${why}`;
};

/** «7 h 30 en 4 tareas». */
export const dayHeadline = (day: TimesheetDay, minutes: number): string =>
  day.lines.length === 0
    ? day.uses === 0
      ? "Sin uso de IA"
      : "Sin tareas todavía"
    : `${formatMinutes(minutes)} en ${plural(day.lines.length, "tarea", "tareas")}`;

/** Aviso de jornada (05 § Horas sugeridas), en grafito, sin alarma. */
export const workdayNote = (day: TimesheetDay, minutes: number): string => {
  const w = day.workday;
  if (w.hours === 0) {
    return w.kind === "holiday" ? "Festivo: no hay jornada." : "Día sin jornada.";
  }
  const remaining = Math.round(w.hours * 60 - minutes - w.trackerHours * 60);
  const tracker =
    w.trackerHours > 0 ? ` Cuenta ${formatHours(w.trackerHours)} que ya tienes en Redmine.` : "";
  const jornada = formatHours(w.hours);
  if (remaining > 0)
    return `Te faltan ${formatMinutes(remaining)} para tu jornada de ${jornada}.${tracker}`;
  if (remaining < 0)
    return `Te pasas ${formatMinutes(-remaining)} de tu jornada de ${jornada}.${tracker}`;
  return `Jornada completa.${tracker}`;
};

/** La jornada en una barra (0–1): lo de Forge, lo que ya está en Redmine y dónde acaba la jornada. */
export const workdayBar = (
  day: TimesheetDay,
  minutes: number,
): { forge: number; tracker: number; goal: number } | null => {
  const goal = day.workday.hours * 60;
  if (goal === 0) return null;
  const tracker = day.workday.trackerHours * 60;
  const scale = Math.max(goal, minutes + tracker);
  return { forge: minutes / scale, tracker: tracker / scale, goal: goal / scale };
};

/** Pie de un día confirmado: lo enviado o lo que falta (el mismo verbo que el botón). */
export const confirmedNote = (day: TimesheetDay, key: KeyState): string => {
  const total = formatMinutes(day.lines.reduce((s, l) => s + l.minutes, 0));
  const tasks = plural(day.lines.length, "tarea", "tareas");
  const rejected = day.lines.filter(
    (l) => l.export?.status === "failed" && l.export.errorKind === "rejected",
  ).length;
  if (rejected > 0) {
    return `Redmine no acepta ${plural(rejected, "tarea", "tareas")}. Reabre el día para corregir${rejected === 1 ? "la" : "las"}.`;
  }
  switch (day.export) {
    case "sent":
      return `${total} enviadas a Redmine en ${tasks}.`;
    case "pending":
      return key === "ok"
        ? `${total} en ${tasks}, enviándose a Redmine.`
        : `${total} en ${tasks}, sin enviar a Redmine.`;
    case "retrying":
      return waitsForKey(key)
        ? `${total} en ${tasks}, sin enviar a Redmine.`
        : `${total} en ${tasks}. Parte no se pudo enviar: Forge lo reintenta cada hora.`;
    // Lo rechazado es quitar la entrada de una tarea que ya no está en el día.
    case "failed":
    case "none":
      return `${total} en ${tasks}.`;
  }
};

/** El botón de confirmar no cambia de nombre; el motivo va en la cabecera de «Sin tarea». */
export const CONFIRM_LABEL = "Confirmar y enviar a Redmine";

export const canConfirm = (day: TimesheetDay): boolean =>
  day.status === "open" && !day.periodClosed && day.uses > 0 && day.unassigned.uses === 0;

/** «Hay 3 usos nuevos desde que confirmaste.» (05 § Usos nuevos tras confirmar). */
export const lateNote = (day: TimesheetDay): string | null => {
  const { uses } = day.newSinceConfirm;
  if (day.status !== "confirmed" || uses === 0) return null;
  return `${uses === 1 ? "Hay 1 uso nuevo" : `Hay ${uses} usos nuevos`} desde que confirmaste. No cambian las horas enviadas: reabre el día si quieres repartirlos.`;
};

// ---- El mes

export type MonthCellKind = "confirmed" | "failed" | "pending" | "idle" | "off" | "future";

export interface MonthCell {
  readonly day: IsoDay;
  readonly n: number;
  readonly kind: MonthCellKind;
  readonly label: string;
}

const MONTH_LABEL: Record<MonthCellKind, string> = {
  confirmed: "confirmado",
  failed: "confirmado, Redmine no aceptó parte de las horas",
  pending: "sin confirmar",
  idle: "sin uso",
  off: "sin jornada",
  future: "",
};

export const monthCells = (days: readonly DaySummary[], today: IsoDay): MonthCell[] =>
  days.map((d) => {
    const kind: MonthCellKind =
      d.status === "confirmed"
        ? d.export === "failed"
          ? "failed"
          : "confirmed"
        : d.status === "open"
          ? "pending"
          : d.day > today
            ? "future"
            : d.workHours > 0
              ? "idle"
              : "off";
    const n = parseIsoDay(d.day).day;
    const label = `${weekdayName(d.day)} ${n}${MONTH_LABEL[kind] ? `, ${MONTH_LABEL[kind]}` : ""}`;
    return { day: d.day, n, kind, label };
  });

/** «12 días confirmados. Falta confirmar el 17.» */
export const monthNote = (days: readonly DaySummary[], today: IsoDay): string => {
  const confirmed = days.filter((d) => d.status === "confirmed").length;
  const missing = days
    .filter((d) => d.status === "open" && d.day < today)
    .map((d) => parseIsoDay(d.day).day);
  const first =
    confirmed === 0
      ? "Ningún día confirmado."
      : `${plural(confirmed, "día confirmado", "días confirmados")}.`;
  if (missing.length === 0) return confirmed === 0 ? first : `${first} Todo al día.`;
  const list =
    missing.length === 1
      ? `el ${missing[0]}`
      : `el ${missing.slice(0, -1).join(", el ")} y el ${missing.at(-1)}`;
  return `${first} Falta confirmar ${list}.`;
};

/** Días del mes del día: del 1 al último. */
export const monthRange = (iso: IsoDay): { from: IsoDay; to: IsoDay } => {
  const d = parseIsoDay(iso);
  const from = `${d.year}-${String(d.month).padStart(2, "0")}-01`;
  const next =
    d.month === 12 ? `${d.year + 1}-01-01` : `${d.year}-${String(d.month + 1).padStart(2, "0")}-01`;
  return { from, to: addIsoDays(next, -1) };
};

// ---- Selector de «Asignar»

export interface TargetOption {
  readonly key: string;
  readonly target: { readonly chargeCodeId: string } | { readonly workItemId: string };
  readonly title: string;
  readonly meta: string;
  /** Una issue sin tarea Redmine: asignarla no resuelve el uso (D98). */
  readonly warning: string | null;
}

export const targetOption = (item: AssignTargetItem): TargetOption => {
  if (item.kind === "charge_code") {
    return {
      key: `c:${item.id}`,
      target: { chargeCodeId: item.id },
      title: chargeCodeTitle(item),
      meta: `${item.projectName}, ${item.clientName}`,
      warning: null,
    };
  }
  return {
    key: `w:${item.id}`,
    target: { workItemId: item.id },
    title: `Issue #${item.number} ${item.title}`,
    meta: item.chargeCode
      ? `${repoName(item.repository)}, tarea ${chargeCodeTitle(item.chargeCode)}`
      : repoName(item.repository),
    warning: item.chargeCode ? null : chargeCodeWarning(item),
  };
};

/** Quita duplicados (una tarea reciente que también está asignada sale una vez, arriba). */
export const targetSections = (
  data: {
    recent: readonly AssignTargetItem[];
    assigned: readonly AssignTargetItem[];
    results: readonly AssignTargetItem[];
  },
  query: string,
): { label: string; options: TargetOption[] }[] => {
  if (query.trim().length > 0) {
    return [{ label: "Resultados", options: data.results.map(targetOption) }];
  }
  const recent = data.recent.map(targetOption);
  const seen = new Set(recent.map((o) => o.key));
  const assigned = data.assigned.map(targetOption).filter((o) => !seen.has(o.key));
  return [
    { label: "Usadas estos días", options: recent },
    { label: "Tus tareas abiertas en Redmine", options: assigned },
  ].filter((s) => s.options.length > 0);
};
