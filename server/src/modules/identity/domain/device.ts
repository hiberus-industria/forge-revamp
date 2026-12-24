import { addDays, dayOf, type Id, type WorkCalendar } from "../../../shared/kernel/index.ts";
import type { PersonId } from "./person.ts";

export type DeviceId = Id<"Device">;
export type DeviceOs = "darwin" | "linux" | "windows" | "wsl";

/** Un equipo donde corre el CLI de una persona. La última señal vive en `DeviceStatus` (D123). */
export interface Device {
  readonly id: DeviceId;
  readonly personId: PersonId;
  readonly label: string;
  readonly os: DeviceOs;
  readonly arch: string;
  /** sha256 del id de máquina del SO; nunca el id en claro (D123). */
  readonly machineHash: string;
  readonly createdAt: Date;
  readonly revokedAt: Date | null;
}

export const isActive = (device: Device): boolean => device.revokedAt === null;

export const belongsTo = (device: Device, personId: PersonId): boolean =>
  device.personId === personId && isActive(device);

/**
 * Registro idempotente (D123): se reutiliza el `deviceId` que guarda el CLI si es de la persona y
 * no está revocado; si no, el dispositivo vivo de esa máquina. Sin ninguno, se crea otro: uno
 * revocado nunca se reactiva.
 */
export const deviceToReuse = (
  personId: PersonId,
  claimed: Device | null,
  sameMachine: Device | null,
): Device | null => {
  if (claimed && belongsTo(claimed, personId)) return claimed;
  if (sameMachine && belongsTo(sameMachine, personId)) return sameMachine;
  return null;
};

/** Lo que llega de una herramienta (D104, 12 § Cuando no llega algo). */
export const TOOL_STATES = ["ok", "no_telemetry", "missing_calls"] as const;
export type ToolState = (typeof TOOL_STATES)[number];

/** Por qué no está en `ok`: lista cerrada y, si se cumplen varios, por este orden (12). */
export const TOOL_REASONS = [
  "managed",
  "other_destination",
  "port_closed",
  "config_missing",
  "sessions_without_signals",
  "no_tokens",
  "sequence_gaps",
] as const;
export type ToolReason = (typeof TOOL_REASONS)[number];

/**
 * Una herramienta en el último heartbeat (D104). Que `state`, `reason` y `since` casen entre sí es
 * cosa del CLI: aquí puede llegar cualquier combinación.
 */
export interface ToolStatus {
  readonly toolKind: string;
  readonly detected: boolean;
  readonly version: string | null;
  readonly state: ToolState;
  readonly reason: ToolReason | null;
  readonly since: string | null;
  /** Registros malformados por motivo. */
  readonly malformed: Readonly<Record<string, number>>;
  readonly lastUseAt: string | null;
}

/** Herramienta detectada que no está al día, cuente o no como problema: sale en Salud (11 § 7). */
export const needsReview = (tool: ToolStatus): boolean => tool.detected && tool.state !== "ok";

/**
 * Lo que cuenta como problema en los contadores, el titular de Salud y Cierre de mes (D104): no, si
 * la telemetría va a otro sitio porque la persona o su empresa lo decidió.
 */
export const isToolProblem = (tool: ToolStatus): boolean =>
  needsReview(tool) && tool.reason !== "managed" && tool.reason !== "other_destination";

/** Días que guarda el diario del dispositivo (D104, 11 § 9). */
export const DIARY_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Días que el diario aún guarda lo que llegó sin tokens desde `since`: corregida la tabla, se
 * vuelve a traducir. Nulo en lo demás, que no se recupera del diario (12 § Qué se recupera).
 */
export const diaryDaysLeft = (tool: ToolStatus, now: Date): number | null => {
  if (tool.state !== "missing_calls" || tool.reason !== "no_tokens" || !tool.since) return null;
  const elapsed = Math.floor(Math.max(0, now.getTime() - Date.parse(tool.since)) / DAY_MS);
  return Math.max(0, DIARY_DAYS - elapsed);
};

/** Consumos descartados en local por canal que no paga Hiberus (D58): solo el recuento. */
export interface DiscardedChannel {
  readonly toolKind: string;
  readonly providerRaw: string;
  readonly count: number;
}

/** Usos que rechazó el servidor en los últimos 30 días (D218): solo el recuento. */
export interface RejectedUsage {
  readonly toolKind: string;
  /** Motivo de la ingesta (D114) o `http_<código>` si no se admitió el lote entero. */
  readonly reason: string;
  readonly count: number;
}

/** Último heartbeat de un dispositivo. */
export interface DeviceStatus {
  readonly deviceId: DeviceId;
  readonly at: Date;
  readonly cliVersion: string;
  /** Vacío con un CLI anterior. */
  readonly tools: readonly ToolStatus[];
  readonly discardedChannels: readonly DiscardedChannel[];
  /** Nulo con un CLI anterior a D218. */
  readonly rejected: readonly RejectedUsage[] | null;
  readonly doctor: Readonly<Record<string, unknown>> | null;
}

/** Relectura pendiente para un dispositivo (D104). */
export interface ResyncRequest {
  readonly id: Id<"ResyncRequest">;
  readonly toolKind: string;
  readonly toolVersion: string | null;
  /** `AAAA-MM-DD`. */
  readonly since: string;
  readonly minCliVersion: string;
}

/**
 * «Sin conexión» (D172): dos días laborables enteros (calendario laboral, D108) sin heartbeat desde
 * el día del último. Visto el viernes, sale sin conexión el miércoles.
 */
export const OFFLINE_AFTER_WORKING_DAYS = 2;

/** Un dispositivo que nunca ha enviado heartbeat cuenta desde su alta. */
export const isOffline = (
  device: Device,
  status: DeviceStatus | null,
  now: Date,
  calendar: WorkCalendar,
): boolean => {
  const today = dayOf(now);
  let missed = 0;
  for (
    let day = addDays(dayOf(status?.at ?? device.createdAt), 1);
    day < today;
    day = addDays(day, 1)
  ) {
    if (calendar.isWorkingDay(day) && ++missed >= OFFLINE_AFTER_WORKING_DAYS) return true;
  }
  return false;
};

/**
 * Conexión de un dispositivo (D172): `covered` si no se conecta pero otro dispositivo vivo de la
 * misma persona sí (WSL apagado mientras se trabaja en Windows): no es un problema.
 */
export type Connection = "online" | "offline" | "covered";

export interface DeviceEntry {
  readonly device: Device;
  readonly status: DeviceStatus | null;
}

/** `entries`: los dispositivos vivos de la persona (puede incluir el propio). */
export const connectionOf = (
  entry: DeviceEntry,
  entries: readonly DeviceEntry[],
  now: Date,
  calendar: WorkCalendar,
): Connection => {
  if (!isOffline(entry.device, entry.status, now, calendar)) return "online";
  const other = entries.some(
    (e) =>
      e.device.id !== entry.device.id &&
      e.device.personId === entry.device.personId &&
      isActive(e.device) &&
      e.status !== null &&
      !isOffline(e.device, e.status, now, calendar),
  );
  return other ? "covered" : "offline";
};

const REJECTED_WINDOW_MS = 30 * DAY_MS;

/**
 * Lo rechazado que sigue contando (D218). El CLI ya cuenta solo 30 días; si el último heartbeat es
 * más antiguo, todo lo que dice ha caducado.
 */
export const recentRejected = (status: DeviceStatus | null, now: Date): readonly RejectedUsage[] =>
  status?.rejected && now.getTime() - status.at.getTime() < REJECTED_WINDOW_MS
    ? status.rejected
    : [];

/**
 * Lo que cuenta en el menú (Ajustes para la persona, Salud para un manager; D95, D105): sin
 * conexión (y sin otro dispositivo de la persona que sí se conecte, D172) o con alguna herramienta
 * sin telemetría o con llamadas que faltan (D104). Un dispositivo con los dos problemas cuenta una
 * vez.
 */
export const needsAttention = (
  entry: DeviceEntry,
  entries: readonly DeviceEntry[],
  now: Date,
  calendar: WorkCalendar,
): boolean =>
  connectionOf(entry, entries, now, calendar) === "offline" ||
  (entry.status?.tools.some(isToolProblem) ?? false);

/** Versión `X.Y.Z` (con sufijos ignorados); nula si no se entiende (p. ej. `dev`). */
const versionParts = (raw: string): [number, number, number] | null => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(raw);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

/** Si `version` es anterior a `min`. Una versión que no se entiende no es antigua. */
export const isOlderVersion = (version: string, min: string): boolean => {
  const a = versionParts(version);
  const b = versionParts(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d < 0;
  }
  return false;
};
