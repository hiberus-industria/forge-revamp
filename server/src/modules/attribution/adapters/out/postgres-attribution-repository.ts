import { and, asc, count, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import { type Day, type Id, newId } from "../../../../shared/kernel/index.ts";
import type { ChangeCursor } from "../../../usage/index.ts";
import {
  type AttributionRepository,
  dayKey,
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

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

const saveCursor = async (tx: Tx, cursor: ChangeCursor): Promise<void> => {
  await tx
    .insert(resolveCursor)
    .values({ id: 1, changeXid: cursor.xid, usageEventId: cursor.id })
    .onConflictDoUpdate({
      target: resolveCursor.id,
      set: { changeXid: cursor.xid, usageEventId: cursor.id },
    });
};

export const postgresAttributionRepository = (db: Database): AttributionRepository => ({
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

  async apply({ resolved, cursor }, at) {
    await db.transaction(async (tx) => {
      if (resolved.length) {
        await tx
          .insert(attributions)
          .values(
            resolved.map(({ id, resolution: r, frozen }) => ({
              usageEventId: id,
              status: r.status,
              source: r.source,
              chargeCodeId: r.chargeCodeId,
              workItemId: r.workItemId,
              workItemSource: r.workItemSource,
              frozenAt: frozen ? at : null,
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
            // Nunca se pisa una imputación congelada (D70), aunque la congelen a la vez.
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

  async confirmedDays(pairs) {
    if (pairs.length === 0) return new Set();
    const rows = await db
      .select({ personId: confirmedDays.personId, day: confirmedDays.day })
      .from(confirmedDays)
      .where(
        and(
          inArray(confirmedDays.personId, [...new Set(pairs.map((p) => p.personId))]),
          inArray(confirmedDays.day, [...new Set(pairs.map((p) => p.day))]),
        ),
      );
    return new Set(rows.map((r) => dayKey(r.personId, r.day as Day)));
  },

  async confirmDay(personId, day, ids, at) {
    await db.transaction(async (tx) => {
      await tx
        .insert(confirmedDays)
        .values({ personId, day, confirmedAt: at })
        .onConflictDoNothing();
      if (ids.length) {
        await tx
          .update(attributions)
          .set({ frozenAt: at })
          .where(and(inArray(attributions.usageEventId, [...ids]), isNull(attributions.frozenAt)));
      }
    });
  },

  async reopenDay(personId, day, ids) {
    await db.transaction(async (tx) => {
      await tx
        .delete(confirmedDays)
        .where(and(eq(confirmedDays.personId, personId), eq(confirmedDays.day, day)));
      if (ids.length) {
        await tx
          .update(attributions)
          .set({ frozenAt: null })
          .where(inArray(attributions.usageEventId, [...ids]));
      }
    });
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
