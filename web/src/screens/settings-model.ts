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

const dayOf = (iso: string): IsoDay => isoDay(madridDate(new Date(iso)));

/** «15 de octubre» si no es del mes en curso: el día solo parecería de este. */
const otherMonth = (iso: string, now: Date): string | null => {
  const at = madridDate(new Date(iso));
  const today = madridDate(now);
  return at.year === today.year && at.month === today.month
    ? null
    : `${at.day} de ${monthName(at.month)}`;
};

/** «martes 15». */
export const shortDay = (iso: string, now: Date): string =>
  otherMonth(iso, now) ?? formatWeekdayDay(dayOf(iso));

/** «15», donde no cabe más. */
export const dayNumber = (iso: string, now: Date): string =>
  otherMonth(iso, now) ?? String(madridDate(new Date(iso)).day);

export type DeviceState =
  /** Recién añadido: sin heartbeat y aún sin dos días laborables desde su alta. */
  | { readonly kind: "waiting" }
  | { readonly kind: "offline"; readonly since: string }
  /**
   * Sin conexión, pero otro dispositivo de la persona sí se conecta (D172): no es un problema, salvo que
   * su último heartbeat trajera una herramienta que no llega.
   */
  | { readonly kind: "covered"; readonly since: string }
  /** Alguna herramienta sin telemetría o con llamadas que faltan (D104); la más urgente se dice. */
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
  // Como en Salud, la que no envía nada va antes que la que envía a medias.
  const problems = (d.status?.tools ?? []).filter((t) => t.detected && isToolProblem(t));
  const tool = problems.find((t) => t.state === "no_telemetry") ?? problems[0];
  // Antes que `covered`: el servidor la cuenta en el menú y en Salud, y aquí tiene que decirse cuál es.
  if (tool) return { kind: "tool", tool };
  if (d.connection === "covered") return { kind: "covered", since };
  if (!d.status) return { kind: "waiting" };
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
  now: Date,
  where = "",
): string => {
  const what = t.state === "missing_calls" ? "Faltan llamadas de" : "No llega la telemetría de";
  return `${what} ${toolName(t.toolKind)}${where}${t.since ? ` desde el ${shortDay(t.since, now)}` : ""}`;
};

/** El cuadro de su estado: hueco si no se conecta pero no es un problema, o si aún se le espera. */
export const deviceTone = (s: DeviceState): "bad" | "good" | "quiet" =>
  isProblem(s) ? "bad" : s.kind === "covered" || s.kind === "waiting" ? "quiet" : "good";

/** Lo que dice la fila del dispositivo, a la derecha. */
export const deviceStateText = (s: DeviceState, now: Date): string => {
  switch (s.kind) {
    case "waiting":
      return "Esperando su primera señal";
    case "offline":
    case "covered":
      return `Sin conexión desde el ${shortDay(s.since, now)}`;
    case "tool":
      return toolProblemText(s.tool, now);
    case "idle":
      return `Sin uso desde el ${shortDay(s.since, now)}`;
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
  return `el ${shortDay(iso, now)}`;
};

/** «No llega telemetría desde el 14» o «Faltan llamadas desde el 14»: su fila, en Ajustes y en Salud. */
export const missingText = (
  t: { readonly state: DeviceTool["state"]; readonly since: string | null },
  now: Date,
): string => {
  const what = t.state === "missing_calls" ? "Faltan llamadas" : "No llega telemetría";
  return `${what}${t.since ? ` desde el ${dayNumber(t.since, now)}` : ""}`;
};

/** El estado de una herramienta en su fila de Ajustes; en grafito, lo que no dice nada o va a otro sitio. */
export const toolState = (
  t: Pick<DeviceTool, "state" | "reason" | "since" | "lastUseAt">,
  now: Date,
): { text: string; tone: "bad" | "good" | "quiet" } => {
  if (t.state !== "ok")
    return { text: missingText(t, now), tone: isToolProblem(t) ? "bad" : "quiet" };
  return t.lastUseAt
    ? { text: `Último uso ${ago(t.lastUseAt, now)}`, tone: "good" }
    : { text: "Sin usos todavía", tone: "quiet" };
};

/** Qué pasa y qué hacer, y un comando que copiar si el texto acaba en él. */
export interface Advice {
  readonly text: string;
  readonly command?: string;
}

/** Lo que queda de diario. Sin el dato (el servidor no exige que case con el motivo), no se dice nada. */
const diaryText = (daysLeft: number | null): string => {
  if (daysLeft === null) return "";
  if (daysLeft === 0) return "Lo más antiguo guardado ya se ha borrado. ";
  return `Forge guarda ${daysLeft} ${daysLeft === 1 ? "día" : "días"} más lo que reconoció de las señales: al corregirlo se recupera lo que se pueda. `;
};

/** Qué hay que cerrar para que una herramienta vuelva a leer su configuración. */
const restartOf = (toolKind: string): { what: string; reopen: string } => {
  switch (toolKind) {
    // Un aviso de Copilot no dice de cuál es: puede fallar el de la terminal o el de VS Code (12).
    case "copilot_cli":
      return { what: "la aplicación del terminal y VS Code", reopen: "abrirlos" };
    // Va dentro de VS Code: por separado no se puede cerrar.
    case "copilot_vscode":
      return { what: "VS Code", reopen: "abrirlo" };
    default:
      return { what: toolName(toolKind), reopen: "abrirla" };
  }
};

/**
 * Qué hacer con una herramienta que no está al día, según su motivo (11 § 7): en Ajustes, a la persona;
 * en Salud, al manager. Manda el motivo, case o no con el estado.
 */
export const toolAdvice = (
  t: Pick<DeviceTool, "toolKind" | "reason" | "diaryDaysLeft">,
  place: "settings" | "health",
): Advice => {
  const own = place === "settings";
  const name = toolName(t.toolKind);
  switch (t.reason) {
    case "managed":
      return {
        text: own
          ? `La telemetría de ${name} la configura tu empresa: ese uso no se cuenta.`
          : `La telemetría de ${name} la configura la empresa: ese uso no se cuenta.`,
      };
    case "other_destination":
      return {
        text: own
          ? `Envías la telemetría de ${name} a otro sitio: ese uso no se cuenta.`
          : `La persona envía la telemetría de ${name} a otro sitio: ese uso no se cuenta.`,
      };
    case "port_closed":
    case "config_missing":
      return own
        ? { text: "Ejecuta forge doctor --fix en él." }
        : { text: "Se repara en él con:", command: "forge doctor --fix" };
    case "sessions_without_signals": {
      const { what, reopen } = restartOf(t.toolKind);
      return own
        ? {
            text: `Cierra ${what} y vuelve a ${reopen}. Si sigue igual, ejecuta forge doctor --fix en él.`,
          }
        : {
            text: `Hay que cerrar ${what} y volver a ${reopen}. Si sigue igual, se repara en él con:`,
            command: "forge doctor --fix",
          };
    }
    case "no_tokens": {
      const text = `${diaryText(t.diaryDaysLeft)}Se corrige con una versión nueva de Forge.`;
      return { text: own ? text : `${text} Después, pide una relectura.` };
    }
    case "sequence_gaps":
      return {
        text: `Algunas señales no llegaron y no se pueden recuperar. ${own ? "Compruébalo" : "Que lo compruebe"} en él con:`,
        command: "forge doctor",
      };
    case null:
      return {
        text: own ? "Compruébalo en él con:" : "Que lo compruebe en él con:",
        command: "forge doctor",
      };
  }
};

/** Lo que va bajo el estado de una herramienta en Ajustes; nulo si su estado ya lo dice todo. */
export const settingsAdvice = (t: DeviceTool): Advice | null => {
  if (t.state !== "ok") return toolAdvice(t, "settings");
  // opencode lo reinicia Forge al activarlo (12 § Activación).
  if (t.lastUseAt || t.toolKind === "opencode") return null;
  switch (t.toolKind) {
    case "copilot_cli":
      return {
        text: "Si ya tenías un terminal abierto al activar Forge, cierra su aplicación y vuelve a abrirla.",
      };
    case "copilot_vscode":
      return {
        text: "Si VS Code ya estaba abierto al activar Forge, ciérralo y vuelve a abrirlo.",
      };
    default:
      return { text: "Si ya estaba abierta al activar Forge, ciérrala y vuelve a abrirla." };
  }
};

/** Un dispositivo sin herramientas que enseñar: por qué. */
export const noToolsText = (d: Device): string => {
  if (!d.status) return "Aún no ha enviado su primera señal.";
  // Un Forge anterior no manda ninguna, ni las que no encuentra.
  return d.status.tools.length > 0
    ? "No ha encontrado ninguna herramienta de IA."
    : "Sin herramientas que enseñar todavía.";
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
      title: `Tu ${offline.d.label} no se conecta desde el ${shortDay(offline.s.since, now)}.`,
      lead: "Lo que Forge haya guardado en él llegará cuando vuelva.",
      tab: "devices",
    };
  }
  const silent = states.find((x) => x.s.kind === "tool");
  if (silent && silent.s.kind === "tool") {
    return {
      title: `${toolProblemText(silent.s.tool, now, ` en tu ${silent.d.label}`)}.`,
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
        ? "Tus dispositivos se conectan y Redmine recibe tus horas."
        : "Tus dispositivos se conectan.",
    tab: null,
  };
};

/** Otro dispositivo que sí se conecta, para decirlo como un hecho (11 § 7). */
export const otherConnected = (devices: readonly Device[], except: string): Device | null =>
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
