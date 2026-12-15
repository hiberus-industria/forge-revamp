// Peticiones de relectura (D104, D170): a quién se piden y en qué estado está cada dispositivo.
import type { Id } from "../../../shared/kernel/index.ts";
import { type DeviceEntry, type DeviceId, isActive, isOlderVersion } from "./device.ts";
import type { PersonId } from "./person.ts";

export type ResyncRequestId = Id<"ResyncRequest">;

/** Una petición de relectura tal como la pide un manager. */
export interface ResyncSpec {
  readonly toolKind: string;
  /** Nula: todas las versiones. */
  readonly toolVersion: string | null;
  /** `AAAA-MM-DD`. */
  readonly since: string;
  readonly minCliVersion: string;
  readonly reason: string;
}

export interface ResyncRequestRecord extends ResyncSpec {
  readonly id: ResyncRequestId;
  readonly requestedBy: PersonId;
  readonly requestedAt: Date;
}

/** Fila de `resync_request_devices`. */
export interface ResyncDeviceRow {
  readonly deviceId: DeviceId;
  readonly deliveredAt: Date | null;
  readonly doneAt: Date | null;
}

/**
 * Los dispositivos vivos que tienen esa herramienta (y versión) en su último heartbeat. Un
 * recolector que no detecta su harness no tiene nada que releer.
 */
export const resyncTargets = (
  spec: Pick<ResyncSpec, "toolKind" | "toolVersion">,
  entries: readonly DeviceEntry[],
): DeviceId[] =>
  entries
    .filter(
      ({ device, status }) =>
        isActive(device) &&
        (status?.collectors.some(
          (c) =>
            c.toolKind === spec.toolKind &&
            c.detected &&
            (spec.toolVersion === null || c.harnessVersion === spec.toolVersion),
        ) ??
          false),
    )
    .map(({ device }) => device.id);

/** Sin heartbeat durante 14 días, el dispositivo deja de contar en el avance (D170). */
export const RESYNC_GONE_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Estado de un dispositivo en una petición (D170), deducido al leer: hecha; fuera (revocado o sin
 * heartbeat en 14 días, no cuenta); Forge antiguo (su CLI no la ejecuta); o pendiente.
 * `entry` es nulo si el dispositivo ya no está vivo.
 */
export type ResyncDeviceState = "done" | "gone" | "old_cli" | "pending";

export const resyncDeviceState = (
  row: ResyncDeviceRow,
  entry: DeviceEntry | null,
  minCliVersion: string,
  now: Date,
): ResyncDeviceState => {
  if (row.doneAt) return "done";
  if (!entry || !isActive(entry.device)) return "gone";
  const last = entry.status?.at ?? entry.device.createdAt;
  if (now.getTime() - last.getTime() > RESYNC_GONE_AFTER_MS) return "gone";
  if (entry.status && isOlderVersion(entry.status.cliVersion, minCliVersion)) return "old_cli";
  return "pending";
};
