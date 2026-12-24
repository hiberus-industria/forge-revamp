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

/** Estado de un recolector en el último heartbeat (D104). */
export interface CollectorStatus {
  readonly toolKind: string;
  readonly detected: boolean;
  readonly harnessVersion: string | null;
  /** Rango de versiones del harness cubierto por las fixtures del recolector. */
  readonly testedRange: { readonly min: string | null; readonly max: string | null } | null;
  readonly state: "ok" | "untested" | "paused";
  readonly reason: string | null;
  readonly since: string | null;
  /** Registros malformados por motivo. */
  readonly malformed: Readonly<Record<string, number>>;
  readonly lastEventAt: string | null;
}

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

/**
 * Recuperación del mes en la primera pasada del daemon (D168): desde qué día lee y cuándo terminó
 * (una pasada completa con la cola vacía). Nulo con un CLI anterior a D168.
 */
export interface Backfill {
  /** `AAAA-MM-DD`. */
  readonly since: string;
  readonly doneAt: string | null;
}

/** Último heartbeat de un dispositivo. */
export interface DeviceStatus {
  readonly deviceId: DeviceId;
  readonly at: Date;
  readonly cliVersion: string;
  readonly collectors: readonly CollectorStatus[];
  readonly discardedChannels: readonly DiscardedChannel[];
  /** Nulo con un CLI anterior a D218. */
  readonly rejected: readonly RejectedUsage[] | null;
  readonly doctor: Readonly<Record<string, unknown>> | null;
  readonly backfill: Backfill | null;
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

const REJECTED_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Lo rechazado que sigue contando (D218). El CLI ya cuenta solo 30 días; si el último heartbeat es
 * más antiguo, todo lo que dice ha caducado.
 */
export const recentRejected = (status: DeviceStatus | null, now: Date): readonly RejectedUsage[] =>
  status?.rejected && now.getTime() - status.at.getTime() < REJECTED_WINDOW_MS
    ? status.rejected
    : [];

export const hasPausedCollector = (status: DeviceStatus | null): boolean =>
  status?.collectors.some((c) => c.state === "paused") ?? false;

/**
 * Lo que cuenta en el menú (Ajustes para la persona, Salud para un manager; D95, D105): sin
 * conexión (y sin otro dispositivo de la persona que sí se conecte, D172) o con alguna herramienta
 * en pausa. Un dispositivo con los dos problemas cuenta una vez.
 */
export const needsAttention = (
  entry: DeviceEntry,
  entries: readonly DeviceEntry[],
  now: Date,
  calendar: WorkCalendar,
): boolean =>
  connectionOf(entry, entries, now, calendar) === "offline" || hasPausedCollector(entry.status);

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
