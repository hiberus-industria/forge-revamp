// Ajustes (visual-direction § Ajustes, 11-insights § 7): estados de dispositivo, titular y jornada,
// sin React.
import type { components } from "../api/schema.gen.ts";
import {
  addIsoDays,
  formatHours,
  formatWeekdayDay,
  type IsoDay,
  isoDay,
  madridDate,
  monthName,
  parseIsoDay,
  weekdayIndex,
} from "../locale.ts";
import { type KeyState, toolName } from "./timesheet-model.ts";

export type Device = components["schemas"]["Device"];
export type DeviceTool = components["schemas"]["DeviceTool"];
export type WorkCalendarYear = components["schemas"]["WorkCalendarYear"];

/** Sin usos en 48 h con heartbeat al día: «Sin uso» (11 § 7), no es un problema. */
const IDLE_MS = 48 * 3_600_000;

const OS: Record<Device["os"], string> = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
  wsl: "WSL",
};

export const osName = (os: Device["os"]): string => OS[os];

const SOURCES: Record<string, string> = {
  claude_code: "Ficheros de sesión",
  copilot_cli: "Ficheros de sesión",
  copilot_vscode: "Telemetría a fichero",
  opencode: "Base de datos local",
};

export const toolSource = (kind: string): string => SOURCES[kind] ?? "Datos locales";

const dayOf = (iso: string): IsoDay => isoDay(madridDate(new Date(iso)));

/** «martes 15». */
const shortDay = (iso: string): string => formatWeekdayDay(dayOf(iso));

export type DeviceState =
  /** Recién añadido: sin heartbeat y aún sin dos días laborables desde su alta. */
  | { readonly kind: "waiting" }
  | { readonly kind: "offline"; readonly since: string }
  /** Sin conexión, pero otro dispositivo de la persona sí envía (D172): no es un problema. */
  | { readonly kind: "covered"; readonly since: string }
  /** Alguna herramienta sin telemetría o con llamadas que faltan (D104); la primera se dice. */
  | { readonly kind: "tool"; readonly tool: DeviceTool }
  | { readonly kind: "idle"; readonly since: string }
  | { readonly kind: "ok" };

const lastUse = (d: Device): string | null =>
  (d.status?.tools ?? [])
    .map((t) => t.lastUseAt)
    .filter((at): at is string => at !== null)
    .sort()
    .at(-1) ?? null;

/**
 * Cuenta como problema (D104): no, si la telemetría va a otro sitio porque la persona o su empresa
 * lo decidió.
 */
export const isToolProblem = (t: Pick<DeviceTool, "state" | "reason">): boolean =>
  t.state !== "ok" && t.reason !== "managed" && t.reason !== "other_destination";

/**
 * El estado de un dispositivo sale de su último heartbeat y su último uso (11 § 7). La conexión la
 * calcula el servidor con el calendario laboral (D172), también la de uno que nunca se ha conectado:
 * cuenta desde su alta.
 */
export const deviceState = (d: Device, now: Date): DeviceState => {
  const since = d.status?.at ?? d.createdAt;
  if (d.connection === "offline") return { kind: "offline", since };
  if (d.connection === "covered") return { kind: "covered", since };
  if (!d.status) return { kind: "waiting" };
  const tool = d.status.tools.find((t) => t.detected && isToolProblem(t));
  if (tool) return { kind: "tool", tool };
  const used = lastUse(d);
  if (used && now.getTime() - new Date(used).getTime() > IDLE_MS)
    return { kind: "idle", since: used };
  return { kind: "ok" };
};

/** Cuenta como problema (contador de Ajustes, D104): sin conexión o con una herramienta que no llega. */
export const isProblem = (s: DeviceState): boolean => s.kind === "offline" || s.kind === "tool";

/** «No llega la telemetría de Claude Code en tu portátil desde el martes 15», sin punto (11 § 7). */
export const toolProblemText = (
  t: Pick<DeviceTool, "toolKind" | "state"> & { readonly since: string | null },
  where = "",
): string => {
  const what = t.state === "missing_calls" ? "Faltan llamadas de" : "No llega la telemetría de";
  return `${what} ${toolName(t.toolKind)}${where}${t.since ? ` desde el ${shortDay(t.since)}` : ""}`;
};

/** El cuadro de su estado: hueco si no se conecta pero no es un problema, o si aún se le espera. */
export const deviceTone = (s: DeviceState): "bad" | "good" | "quiet" =>
  isProblem(s) ? "bad" : s.kind === "covered" || s.kind === "waiting" ? "quiet" : "good";

/** Lo que dice la fila del dispositivo, a la derecha. */
export const deviceStateText = (s: DeviceState): string => {
  switch (s.kind) {
    case "waiting":
      return "Esperando su primera señal";
    case "offline":
    case "covered":
      return `Sin conexión desde el ${shortDay(s.since)}`;
    case "tool":
      return toolProblemText(s.tool);
    case "idle":
      return `Sin uso desde el ${shortDay(s.since)}`;
    case "ok":
      return "Al día";
  }
};

/** Debajo del nombre: «Windows, Forge 0.4.1». */
export const deviceMeta = (d: Device): string =>
  d.status ? `${osName(d.os)}, Forge ${d.status.cliVersion}` : osName(d.os);

export const ago = (iso: string, now: Date): string => {
  const minutes = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return "hace un momento";
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  return `el ${shortDay(iso)}`;
};

/** Estado de una herramienta: «Leyendo», «No llega telemetría desde el 14» o «Faltan llamadas…». */
export const toolState = (
  t: Pick<DeviceTool, "state" | "reason" | "since">,
): { text: string; problem: boolean } => {
  if (t.state === "ok") return { text: "Leyendo", problem: false };
  const what = t.state === "missing_calls" ? "Faltan llamadas" : "No llega telemetría";
  const since = t.since ? ` desde el ${parseIsoDay(dayOf(t.since)).day}` : "";
  return { text: `${what}${since}`, problem: isToolProblem(t) };
};

export const toolLabel = (t: { toolKind: string; version: string | null }): string =>
  t.version ? `${toolName(t.toolKind)} ${t.version}` : toolName(t.toolKind);

/** Usos descartados por canales que no paga Hiberus (D58). */
export const discardedNote = (d: Device): string => {
  const list = (d.status?.discardedChannels ?? []).filter((c) => c.count > 0);
  if (list.length === 0) return "No ha descartado nada.";
  const parts = list.map(
    (c) =>
      `${c.count} ${c.count === 1 ? "uso" : "usos"} de ${toolName(c.toolKind)} con ${c.providerRaw}`,
  );
  return `Ha descartado ${parts.join(" y ")}: no los paga Hiberus y no han salido del dispositivo.`;
};

/**
 * El titular de Ajustes: el primer problema de la persona o «Todo al día.» (11 § 5). De lo que no se
 * ha podido leer no dice nada (D220): la clave `unread` o los dispositivos sin definir.
 */
export const settingsHeadline = (
  key: KeyState | "unread",
  devices: readonly Device[] | undefined,
  now: Date,
): { title: string; lead: string | null; tab: "account" | "devices" | null } => {
  if (key === "missing" || key === "invalid") {
    return {
      title: "Forge no puede enviar tus horas a Redmine.",
      lead:
        key === "invalid"
          ? "Redmine ya no acepta tu clave. Cambia la clave en Cuenta: las horas pendientes se enviarán solas."
          : "Falta tu clave de Redmine. Los días se confirman igual, pero las horas quedan pendientes de envío hasta que la pongas.",
      tab: "account",
    };
  }
  if (!devices) return { title: "Ajustes", lead: null, tab: "devices" };
  const states = devices.map((d) => ({ d, s: deviceState(d, now) }));
  const offline = states.find((x) => x.s.kind === "offline");
  if (offline && offline.s.kind === "offline") {
    return {
      title: `Tu ${offline.d.label} no se conecta desde el ${shortDay(offline.s.since)}.`,
      lead: "Lo que uses en él llegará cuando vuelva.",
      tab: "devices",
    };
  }
  const silent = states.find((x) => x.s.kind === "tool");
  if (silent && silent.s.kind === "tool") {
    return {
      title: `${toolProblemText(silent.s.tool, ` en tu ${silent.d.label}`)}.`,
      lead: null,
      tab: "devices",
    };
  }
  if (devices.length === 0) {
    return {
      title: "Aún no tienes dispositivos.",
      lead: "Añade uno para que Forge recoja tu uso de IA.",
      tab: "devices",
    };
  }
  const waiting = states.find((x) => x.s.kind === "waiting");
  return {
    title: "Todo al día.",
    lead: waiting
      ? `Tu ${waiting.d.label} aún no ha enviado su primera señal.`
      : key === "ok"
        ? "Tus dispositivos envían y Redmine recibe tus horas."
        : "Tus dispositivos envían.",
    tab: null,
  };
};

/** Otro dispositivo que sí envía, para decirlo como un hecho (11 § 7). */
export const otherSending = (devices: readonly Device[], except: string): Device | null =>
  devices.find((d) => d.id !== except && d.status !== null && d.connection === "online") ?? null;

// ---- Tu ficha: jornada y calendario (D84, D108)

const WEEKDAYS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];

/**
 * La regla general del año en una frase: «8 h 30 de lunes a jueves, 7 h los viernes». Sale de los
 * días de jornada normal de cada día de la semana.
 */
export const workdayRule = (year: WorkCalendarYear): string => {
  const byWeekday = new Map<number, number>();
  for (const d of year.days) {
    if (d.kind !== "regular") continue;
    const w = (new Date(`${d.day}T00:00:00Z`).getUTCDay() + 6) % 7;
    if (!byWeekday.has(w)) byWeekday.set(w, d.hours);
  }
  const runs: { from: number; to: number; hours: number }[] = [];
  for (let w = 0; w < 7; w++) {
    const hours = byWeekday.get(w);
    if (hours === undefined) continue;
    const last = runs.at(-1);
    if (last && last.hours === hours && last.to === w - 1) last.to = w;
    else runs.push({ from: w, to: w, hours });
  }
  const text = (h: number) => (Number.isInteger(h) ? `${h} h` : formatHours(h));
  return runs
    .map((r) =>
      r.from === r.to
        ? `${text(r.hours)} los ${WEEKDAYS[r.from]}${WEEKDAYS[r.from]?.endsWith("s") ? "" : "s"}`
        : `${text(r.hours)} de ${WEEKDAYS[r.from]} a ${WEEKDAYS[r.to]}`,
    )
    .join(", ");
};

/** Días consecutivos agrupados: «1 de enero», «del 1 de julio al 31 de agosto». */
export const dayRanges = (days: readonly IsoDay[]): string[] => {
  const ranges: { from: IsoDay; to: IsoDay }[] = [];
  for (const day of [...days].sort()) {
    const last = ranges.at(-1);
    if (last && addIsoDays(last.to, 1) === day) last.to = day;
    else ranges.push({ from: day, to: day });
  }
  const label = (iso: IsoDay) => {
    const d = parseIsoDay(iso);
    return `${d.day} de ${monthName(d.month)}`;
  };
  // En el mismo mes, el mes una sola vez: «del 13 al 15 de octubre».
  const start = (r: { from: IsoDay; to: IsoDay }) =>
    parseIsoDay(r.from).month === parseIsoDay(r.to).month
      ? String(parseIsoDay(r.from).day)
      : label(r.from);
  return ranges.map((r) => (r.from === r.to ? label(r.from) : `del ${start(r)} al ${label(r.to)}`));
};

/**
 * Tramos de jornada reducida: un fin de semana entre dos laborables reducidos no rompe el tramo
 * («del 1 de julio al 31 de agosto»).
 */
export const reducedRanges = (year: WorkCalendarYear): string[] => {
  const kinds = new Map(year.days.map((d) => [d.day, d.kind]));
  const reduced = (day: IsoDay) => kinds.get(day) === "reduced";
  const weekday = (day: IsoDay, delta: number): IsoDay => {
    let d = addIsoDays(day, delta);
    while (weekdayIndex(d) >= 5) d = addIsoDays(d, delta);
    return d;
  };
  return dayRanges(
    year.days
      .map((d) => d.day)
      .filter(
        (day) =>
          reduced(day) ||
          (weekdayIndex(day) >= 5 && reduced(weekday(day, -1)) && reduced(weekday(day, 1))),
      ),
  );
};

/** Los festivos, por meses: «1, 6 y 29 de enero», «5 de marzo». */
export const holidays = (year: WorkCalendarYear): string[] => {
  const months = new Map<number, number[]>();
  for (const d of year.days) {
    if (d.kind !== "holiday") continue;
    const { month, day } = parseIsoDay(d.day);
    months.set(month, [...(months.get(month) ?? []), day]);
  }
  return [...months].map(([month, days]) => {
    const list = days.length < 2 ? days : [`${days.slice(0, -1).join(", ")} y ${days.at(-1)}`];
    return `${list} de ${monthName(month)}`;
  });
};
