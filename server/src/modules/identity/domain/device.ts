import type { Id } from "../../../shared/kernel/index.ts";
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

/** Último heartbeat de un dispositivo. */
export interface DeviceStatus {
  readonly deviceId: DeviceId;
  readonly at: Date;
  readonly cliVersion: string;
  readonly collectors: readonly CollectorStatus[];
  readonly discardedChannels: readonly DiscardedChannel[];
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
