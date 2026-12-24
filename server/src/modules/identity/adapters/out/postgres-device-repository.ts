import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import type { Id } from "../../../../shared/kernel/index.ts";
import type { DeviceRepository, NewDevice } from "../../application/ports.ts";
import type {
  Backfill,
  CollectorStatus,
  Device,
  DeviceId,
  DeviceOs,
  DeviceStatus,
  DiscardedChannel,
  RejectedUsage,
} from "../../domain/device.ts";
import type { PersonId } from "../../domain/person.ts";
import { deviceStatus, devices, persons, resyncRequestDevices, resyncRequests } from "./schema.ts";

type DeviceRow = typeof devices.$inferSelect;
type StatusRow = typeof deviceStatus.$inferSelect;

const toDevice = (row: DeviceRow): Device => ({
  id: row.id as DeviceId,
  personId: row.personId as PersonId,
  label: row.label,
  os: row.os as DeviceOs,
  arch: row.arch,
  machineHash: row.machineHash,
  createdAt: row.createdAt,
  revokedAt: row.revokedAt,
});

// Los jsonb los escribe solo saveStatus, con los tipos del dominio ya validados en el borde.
const toStatus = (row: StatusRow): DeviceStatus => ({
  deviceId: row.deviceId as DeviceId,
  at: row.at,
  cliVersion: row.cliVersion,
  collectors: row.collectors as CollectorStatus[],
  discardedChannels: row.discardedChannels as DiscardedChannel[],
  rejected: row.rejected as RejectedUsage[] | null,
  doctor: row.doctor as Record<string, unknown> | null,
  backfill: row.backfill as Backfill | null,
});

const one = (rows: DeviceRow[]): Device => {
  const row = rows[0];
  if (!row) throw new Error("El dispositivo no existe");
  return toDevice(row);
};

const active = (personId: PersonId) =>
  and(eq(devices.personId, personId), isNull(devices.revokedAt));

export const postgresDeviceRepository = (db: Database): DeviceRepository => ({
  async findById(id) {
    const rows = await db.select().from(devices).where(eq(devices.id, id)).limit(1);
    return rows[0] ? toDevice(rows[0]) : null;
  },

  async findActiveByMachine(personId, machineHash) {
    const rows = await db
      .select()
      .from(devices)
      .where(and(active(personId), eq(devices.machineHash, machineHash)))
      .limit(1);
    return rows[0] ? toDevice(rows[0]) : null;
  },

  async insertOrGetActive(device: NewDevice) {
    const inserted = await db
      .insert(devices)
      .values(device)
      .onConflictDoNothing({
        target: [devices.personId, devices.machineHash],
        where: isNull(devices.revokedAt),
      })
      .returning();
    if (inserted[0]) return { device: toDevice(inserted[0]), created: true };
    const existing = await db
      .select()
      .from(devices)
      .where(and(active(device.personId), eq(devices.machineHash, device.machineHash)));
    return { device: one(existing), created: false };
  },

  async describe(id, description) {
    return one(await db.update(devices).set(description).where(eq(devices.id, id)).returning());
  },

  async revoke(id, at) {
    await db
      .update(devices)
      .set({ revokedAt: at })
      .where(and(eq(devices.id, id), isNull(devices.revokedAt)));
  },

  async activeIdsOf(personId, ids) {
    const rows = await db
      .select({ id: devices.id })
      .from(devices)
      .where(and(active(personId), inArray(devices.id, [...ids])));
    return rows.map((r) => r.id as DeviceId);
  },

  async listActive(personId) {
    const rows = await db
      .select()
      .from(devices)
      .leftJoin(deviceStatus, eq(deviceStatus.deviceId, devices.id))
      .where(active(personId))
      .orderBy(asc(devices.createdAt));
    return rows.map((r) => ({
      device: toDevice(r.devices),
      status: r.device_status ? toStatus(r.device_status) : null,
    }));
  },

  async listAllActive() {
    const rows = await db
      .select({ devices, device_status: deviceStatus, personName: persons.name })
      .from(devices)
      .innerJoin(persons, eq(persons.id, devices.personId))
      .leftJoin(deviceStatus, eq(deviceStatus.deviceId, devices.id))
      .where(and(isNull(devices.revokedAt), isNull(persons.deactivatedAt)))
      .orderBy(asc(devices.createdAt));
    return rows.map((r) => ({
      device: toDevice(r.devices),
      status: r.device_status ? toStatus(r.device_status) : null,
      personName: r.personName,
    }));
  },

  async saveStatus(status) {
    const values = {
      at: status.at,
      cliVersion: status.cliVersion,
      collectors: status.collectors,
      discardedChannels: status.discardedChannels,
      rejected: status.rejected,
      doctor: status.doctor,
      backfill: status.backfill,
    };
    await db
      .insert(deviceStatus)
      .values({ deviceId: status.deviceId, ...values })
      .onConflictDoUpdate({ target: deviceStatus.deviceId, set: values });
  },

  async syncResyncs(deviceId, done, at) {
    return db.transaction(async (tx) => {
      if (done.length) {
        await tx
          .update(resyncRequestDevices)
          .set({ doneAt: at })
          .where(
            and(
              eq(resyncRequestDevices.deviceId, deviceId),
              inArray(resyncRequestDevices.requestId, [...done]),
              isNull(resyncRequestDevices.doneAt),
            ),
          );
      }
      const pending = await tx
        .select({
          id: resyncRequests.id,
          toolKind: resyncRequests.toolKind,
          toolVersion: resyncRequests.toolVersion,
          since: resyncRequests.since,
          minCliVersion: resyncRequests.minCliVersion,
        })
        .from(resyncRequestDevices)
        .innerJoin(resyncRequests, eq(resyncRequests.id, resyncRequestDevices.requestId))
        .where(
          and(eq(resyncRequestDevices.deviceId, deviceId), isNull(resyncRequestDevices.doneAt)),
        )
        .orderBy(asc(resyncRequests.requestedAt));
      if (pending.length) {
        await tx
          .update(resyncRequestDevices)
          .set({ deliveredAt: sql`coalesce(${resyncRequestDevices.deliveredAt}, ${at})` })
          .where(
            and(
              eq(resyncRequestDevices.deviceId, deviceId),
              inArray(
                resyncRequestDevices.requestId,
                pending.map((p) => p.id),
              ),
            ),
          );
      }
      return pending.map((p) => ({ ...p, id: p.id as Id<"ResyncRequest"> }));
    });
  },

  async createResync(request, deviceIds) {
    await db.transaction(async (tx) => {
      await tx.insert(resyncRequests).values({
        id: request.id,
        toolKind: request.toolKind,
        toolVersion: request.toolVersion,
        since: request.since,
        minCliVersion: request.minCliVersion,
        reason: request.reason,
        requestedBy: request.requestedBy,
        requestedAt: request.requestedAt,
      });
      await tx
        .insert(resyncRequestDevices)
        .values(deviceIds.map((deviceId) => ({ requestId: request.id, deviceId })));
    });
  },

  async recentResyncs(limit) {
    const requests = await db
      .select({ r: resyncRequests, requestedByName: persons.name })
      .from(resyncRequests)
      .innerJoin(persons, eq(persons.id, resyncRequests.requestedBy))
      .orderBy(desc(resyncRequests.requestedAt))
      .limit(limit);
    if (requests.length === 0) return [];
    const rows = await db
      .select()
      .from(resyncRequestDevices)
      .where(
        inArray(
          resyncRequestDevices.requestId,
          requests.map((x) => x.r.id),
        ),
      );
    return requests.map(({ r, requestedByName }) => ({
      request: {
        id: r.id as Id<"ResyncRequest">,
        toolKind: r.toolKind,
        toolVersion: r.toolVersion,
        since: r.since,
        minCliVersion: r.minCliVersion,
        reason: r.reason,
        requestedBy: r.requestedBy as PersonId,
        requestedAt: r.requestedAt,
      },
      requestedByName,
      devices: rows
        .filter((d) => d.requestId === r.id)
        .map((d) => ({
          deviceId: d.deviceId as DeviceId,
          deliveredAt: d.deliveredAt,
          doneAt: d.doneAt,
        })),
    }));
  },
});
