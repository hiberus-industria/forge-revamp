import { and, asc, count, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Database, Transaction } from "../../../../shared/db/client.ts";
import { lockKeys } from "../../../../shared/db/locks.ts";
import { type Day, type Id, newId, type Period } from "../../../../shared/kernel/index.ts";
import type { ChangeCursor } from "../../../usage/index.ts";
import {
  type AttributionRepository,
  dayKey,
  dayLockKey,
  type PersonId,
  type StoredAttribution,
  type UsageEventId,
} from "../../application/ports.ts";
import type {
  ActiveContext,
  ChargeCodeId,
  ChargeCodeSource,
  Resolution,
  WorkItemId,
  WorkItemSource,
} from "../../domain/attribution.ts";
import {
  activeContexts,
  attributions,
  confirmedDays,
  manualAssignments,
  resolveCursor,
} from "./schema.ts";

type Row = typeof attributions.$inferSelect;

const toResolution = (r: Row): Resolution => {
  const workItemId = (r.workItemId as WorkItemId | null) ?? null;
  const workItemSource = (r.workItemSource as WorkItemSource | null) ?? null;
  return r.status === "resolved" && r.chargeCodeId && r.source
    ? {
        status: "resolved",
        source: r.source as ChargeCodeSource,
        chargeCodeId: r.chargeCodeId as ChargeCodeId,
        workItemId,
        workItemSource,
      }
    : { status: "unresolved", source: null, chargeCodeId: null, workItemId, workItemSource };
};

const toContext = (r: typeof activeContexts.$inferSelect): ActiveContext => ({
  deviceId: r.deviceId,
  target: r.chargeCodeId
    ? { kind: "charge_code", id: r.chargeCodeId as ChargeCodeId }
    : { kind: "work_item", id: r.workItemId as WorkItemId },
  startsAt: r.startsAt,
  endsAt: r.endsAt,
});

const saveCursor = async (tx: Transaction, cursor: ChangeCursor): Promise<void> => {
  await tx
    .insert(resolveCursor)
    .values({ id: 1, changeXid: cursor.xid, usageEventId: cursor.id })
    .onConflictDoUpdate({
      target: resolveCursor.id,
      set: { changeXid: cursor.xid, usageEventId: cursor.id },
    });
};

/** Bloqueo compartido de los meses y los que están cerrados (periods.guard, D193). */
type ClosedGuard = (tx: Transaction, periods: Iterable<Period>) => Promise<Set<Period>>;

export const postgresAttributionRepository = (
  db: Database,
  guard: ClosedGuard | null = null,
): AttributionRepository => ({
  async cursor() {
    const [row] = await db.select().from(resolveCursor).where(eq(resolveCursor.id, 1));
    return row ? { xid: row.changeXid, id: row.usageEventId as Id<"UsageEvent"> } : null;
  },

  async current(ids) {
    if (ids.length === 0) return new Map();
    const rows = await db
      .select()
      .from(attributions)
      .where(inArray(attributions.usageEventId, [...ids]));
    return new Map(
      rows.map((r) => [
        r.usageEventId as UsageEventId,
        {
          resolution: toResolution(r),
          frozenAt: r.frozenAt,
          version: r.version,
        } satisfies StoredAttribution,
      ]),
    );
  },

  async apply({ resolved: all, cursor, openOnly }, at) {
    await db.transaction(async (tx) => {
      let resolved = all;
      if (openOnly && guard && resolved.length) {
        const closed = await guard(
          tx,
          resolved.map((r) => r.day.slice(0, 7) as Period),
        );
        resolved = resolved.filter((r) => !closed.has(r.day.slice(0, 7) as Period));
      }
      if (resolved.length) {
        // Bloqueo compartido de cada persona-día: confirmar o reabrir (exclusivo) espera a este lote
        // y este lote a ellos, así el día confirmado se lee ya resuelto (F010).
        const pairs = new Map(resolved.map((r) => [dayKey(r.personId, r.day), r]));
        await lockKeys(
          tx,
          [...pairs.values()].map((r) => dayLockKey(r.personId, r.day)),
          "shared",
        );
        const rows = await tx
          .select({ personId: confirmedDays.personId, day: confirmedDays.day })
          .from(confirmedDays)
          .where(
            and(
              inArray(confirmedDays.personId, [...new Set(resolved.map((r) => r.personId))]),
              inArray(confirmedDays.day, [...new Set(resolved.map((r) => r.day))]),
            ),
          );
        const confirmed = new Set(rows.map((r) => dayKey(r.personId, r.day as Day)));
        await tx
          .insert(attributions)
          .values(
            resolved.map(({ id, resolution: r, personId, day }) => ({
              usageEventId: id,
              status: r.status,
              source: r.source,
              chargeCodeId: r.chargeCodeId,
              workItemId: r.workItemId,
              workItemSource: r.workItemSource,
              // Un uso que llega a un día ya confirmado nace congelado (D70, D150).
              frozenAt: confirmed.has(dayKey(personId, day)) ? at : null,
              version: 1,
              resolvedAt: at,
            })),
          )
          .onConflictDoUpdate({
            target: attributions.usageEventId,
            set: {
              status: sql`excluded.status`,
              source: sql`excluded.source`,
              chargeCodeId: sql`excluded.charge_code_id`,
              workItemId: sql`excluded.work_item_id`,
              workItemSource: sql`excluded.work_item_source`,
              frozenAt: sql`excluded.frozen_at`,
              version: sql`${attributions.version} + 1`,
              resolvedAt: sql`excluded.resolved_at`,
            },
            // Nunca se pisa una imputación congelada (D70).
            setWhere: isNull(attributions.frozenAt),
          });
      }
      if (cursor) await saveCursor(tx, cursor);
    });
  },

  async manualFor(ids) {
    if (ids.length === 0) return new Map();
    const rows = await db
      .select()
      .from(manualAssignments)
      .where(inArray(manualAssignments.usageEventId, [...ids]));
    return new Map(
      rows.map((r) => [
        r.usageEventId as UsageEventId,
        {
          chargeCodeId: (r.chargeCodeId as ChargeCodeId | null) ?? null,
          workItemId: (r.workItemId as WorkItemId | null) ?? null,
        },
      ]),
    );
  },

  async setManual(assignments, by, at) {
    if (assignments.length === 0) return;
    await db
      .insert(manualAssignments)
      .values(
        assignments.map(({ id, assignment }) => ({
          usageEventId: id,
          chargeCodeId: assignment.chargeCodeId,
          workItemId: assignment.workItemId,
          byPersonId: by,
          at,
        })),
      )
      .onConflictDoUpdate({
        target: manualAssignments.usageEventId,
        set: {
          chargeCodeId: sql`excluded.charge_code_id`,
          workItemId: sql`excluded.work_item_id`,
          byPersonId: sql`excluded.by_person_id`,
          at: sql`excluded.at`,
        },
      });
  },

  async deleteManual(ids) {
    if (ids.length === 0) return [];
    const rows = await db
      .delete(manualAssignments)
      .where(inArray(manualAssignments.usageEventId, [...ids]))
      .returning({ id: manualAssignments.usageEventId });
    return rows.map((r) => r.id as UsageEventId);
  },

  async activeContexts(personIds, from, to) {
    if (personIds.length === 0) return new Map();
    const rows = await db
      .select()
      .from(activeContexts)
      .where(
        and(
          inArray(activeContexts.personId, [...personIds]),
          lte(activeContexts.startsAt, to),
          or(isNull(activeContexts.endsAt), gt(activeContexts.endsAt, from)),
        ),
      );
    const out = new Map<PersonId, ActiveContext[]>();
    for (const r of rows) {
      const list = out.get(r.personId as PersonId) ?? [];
      list.push(toContext(r));
      out.set(r.personId as PersonId, list);
    }
    return out;
  },

  async replaceActiveContext(personId, next, at) {
    await db.transaction(async (tx) => {
      await tx
        .update(activeContexts)
        .set({ endsAt: at })
        .where(
          and(
            eq(activeContexts.personId, personId),
            or(isNull(activeContexts.endsAt), gt(activeContexts.endsAt, at)),
          ),
        );
      if (next) {
        await tx.insert(activeContexts).values({
          id: newId<"ActiveContext">(),
          personId,
          deviceId: next.deviceId,
          chargeCodeId: next.target.kind === "charge_code" ? next.target.id : null,
          workItemId: next.target.kind === "work_item" ? next.target.id : null,
          startsAt: at,
          endsAt: next.until,
        });
      }
    });
  },

  withDayLock: (personId, day, fn) =>
    db.transaction(async (tx) => {
      await lockKeys(tx, [dayLockKey(personId, day)], "exclusive");
      // El mes del día, compartido: cerrarlo espera a esta orden, y esta lo ve cerrado (D193).
      const period = day.slice(0, 7) as Period;
      const closed = guard ? (await guard(tx, [period])).has(period) : false;
      return fn(tx, { periodClosed: closed });
    }),

  async confirmDay(tx, personId, day, ids, at) {
    await tx.insert(confirmedDays).values({ personId, day, confirmedAt: at }).onConflictDoNothing();
    if (ids.length) {
      await tx
        .update(attributions)
        .set({ frozenAt: at })
        .where(and(inArray(attributions.usageEventId, [...ids]), isNull(attributions.frozenAt)));
    }
  },

  async reopenDay(tx, personId, day, ids) {
    await tx
      .delete(confirmedDays)
      .where(and(eq(confirmedDays.personId, personId), eq(confirmedDays.day, day)));
    if (ids.length) {
      await tx
        .update(attributions)
        .set({ frozenAt: null })
        .where(inArray(attributions.usageEventId, [...ids]));
    }
  },

  async unresolvedIds(afterId, limit) {
    const rows = await db
      .select({ id: attributions.usageEventId })
      .from(attributions)
      .where(
        and(
          eq(attributions.status, "unresolved"),
          isNull(attributions.frozenAt),
          afterId ? gt(attributions.usageEventId, afterId) : undefined,
        ),
      )
      .orderBy(asc(attributions.usageEventId))
      .limit(limit);
    return rows.map((r) => r.id as UsageEventId);
  },

  async idsReferencing({ workItemIds, chargeCodeIds }) {
    if (workItemIds.length === 0 && chargeCodeIds.length === 0) return [];
    const rows = await db
      .select({ id: attributions.usageEventId })
      .from(attributions)
      .where(
        and(
          isNull(attributions.frozenAt),
          or(
            workItemIds.length ? inArray(attributions.workItemId, [...workItemIds]) : undefined,
            chargeCodeIds.length
              ? inArray(attributions.chargeCodeId, [...chargeCodeIds])
              : undefined,
          ),
        ),
      );
    return rows.map((r) => r.id as UsageEventId);
  },

  async counts() {
    const rows = await db
      .select({ status: attributions.status, n: count() })
      .from(attributions)
      .groupBy(attributions.status);
    const n = (s: string) => rows.find((r) => r.status === s)?.n ?? 0;
    return { resolved: n("resolved"), unresolved: n("unresolved") };
  },
});
