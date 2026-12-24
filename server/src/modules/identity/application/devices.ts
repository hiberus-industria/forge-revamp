import type { AuditRecorder } from "../../../shared/audit/index.ts";
import {
  type Clock,
  err,
  newId,
  ok,
  type Result,
  type WorkCalendar,
} from "../../../shared/kernel/index.ts";
import {
  belongsTo,
  type Connection,
  connectionOf,
  type Device,
  type DeviceId,
  type DeviceOs,
  type DiscardedChannel,
  deviceToReuse,
  diaryDaysLeft,
  type RejectedUsage,
  type ResyncRequest,
  type ToolStatus,
} from "../domain/device.ts";
import type { PersonId } from "../domain/person.ts";
import type { DeviceRepository, DeviceWithStatus } from "./ports.ts";

export interface DeviceRegistration {
  /** El que guarda el CLI en `state.db`, si lo tiene (D123). */
  readonly deviceId: DeviceId | null;
  readonly label: string;
  readonly os: DeviceOs;
  readonly arch: string;
  readonly machineHash: string;
}

export interface Heartbeat {
  readonly deviceId: DeviceId;
  readonly cliVersion: string;
  /** Vacío con un CLI anterior. */
  readonly tools: readonly ToolStatus[];
  readonly discardedChannels: readonly DiscardedChannel[];
  /** Nulo con un CLI anterior a D218. */
  readonly rejected: readonly RejectedUsage[] | null;
  readonly doctor: Readonly<Record<string, unknown>> | null;
  /** Relecturas que el dispositivo ya ha hecho (D104). */
  readonly resyncDone: readonly string[];
}

export interface HeartbeatReply {
  readonly minCliVersion: string;
  readonly resyncRequests: readonly ResyncRequest[];
}

/** Un dispositivo de la persona con lo que calcula el servidor, no la SPA. */
export interface DeviceView extends DeviceWithStatus {
  readonly connection: Connection;
  /** Las de su último heartbeat, con los días que quedan de diario (D104). */
  readonly tools: readonly (ToolStatus & { readonly diaryDaysLeft: number | null })[];
}

/** El dispositivo no existe, es de otra persona o está revocado. */
export type DeviceForbidden = "device_forbidden";

export interface Devices {
  register(
    personId: PersonId,
    registration: DeviceRegistration,
  ): Promise<{ device: Device; created: boolean }>;
  heartbeat(
    personId: PersonId,
    heartbeat: Heartbeat,
  ): Promise<Result<HeartbeatReply, DeviceForbidden>>;
  list(personId: PersonId): Promise<DeviceView[]>;
  revoke(personId: PersonId, deviceId: DeviceId): Promise<Result<void, "not_found">>;
  /** De `ids`, los que son de la persona y no están revocados (lo usa la ingesta). */
  activeIdsOf(personId: PersonId, ids: readonly DeviceId[]): Promise<ReadonlySet<DeviceId>>;
}

export const devices = (deps: {
  repository: DeviceRepository;
  audit: AuditRecorder;
  clock: Clock;
  calendar: WorkCalendar;
  minCliVersion: string;
}): Devices => {
  const { repository, audit, clock } = deps;
  return {
    async register(personId, r) {
      const claimed = r.deviceId ? await repository.findById(r.deviceId) : null;
      const sameMachine = await repository.findActiveByMachine(personId, r.machineHash);
      const reuse = deviceToReuse(personId, claimed, sameMachine);
      const description = { label: r.label, os: r.os, arch: r.arch };
      if (reuse)
        return { device: await repository.describe(reuse.id, description), created: false };
      return repository.insertOrGetActive({
        id: newId<"Device">(),
        personId,
        machineHash: r.machineHash,
        createdAt: clock.now(),
        ...description,
      });
    },

    async heartbeat(personId, h) {
      const device = await repository.findById(h.deviceId);
      if (!device || !belongsTo(device, personId)) return err("device_forbidden");
      const at = clock.now();
      await repository.saveStatus({
        deviceId: device.id,
        at,
        cliVersion: h.cliVersion,
        tools: h.tools,
        discardedChannels: h.discardedChannels,
        rejected: h.rejected,
        doctor: h.doctor,
      });
      const resyncRequests = await repository.syncResyncs(device.id, h.resyncDone, at);
      return ok({ minCliVersion: deps.minCliVersion, resyncRequests });
    },

    async list(personId) {
      const list = await repository.listActive(personId);
      const now = clock.now();
      return list.map((entry) => ({
        ...entry,
        connection: connectionOf(entry, list, now, deps.calendar),
        tools: (entry.status?.tools ?? []).map((tool) => ({
          ...tool,
          diaryDaysLeft: diaryDaysLeft(tool, now),
        })),
      }));
    },

    async revoke(personId, deviceId) {
      const device = await repository.findById(deviceId);
      if (!device || device.personId !== personId) return err("not_found");
      if (device.revokedAt) return ok(undefined);
      await repository.revoke(deviceId, clock.now());
      await audit.record({
        actorPersonId: personId,
        action: "identity.revokeDevice",
        entityType: "device",
        entityId: deviceId,
        payload: { label: device.label },
      });
      return ok(undefined);
    },

    async activeIdsOf(personId, ids) {
      return new Set(ids.length ? await repository.activeIdsOf(personId, ids) : []);
    },
  };
};
