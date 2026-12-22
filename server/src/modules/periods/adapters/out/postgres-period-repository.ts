import { and, asc, eq, inArray } from "drizzle-orm";
import type { Database, Transaction } from "../../../../shared/db/client.ts";
import { lockKeys } from "../../../../shared/db/locks.ts";
import type { Period } from "../../../../shared/kernel/index.ts";
import type { PeriodRepository } from "../../application/ports.ts";
import { type PeriodState, type PeriodStatus, periodLockKey } from "../../domain/period-status.ts";
import { periods } from "./schema.ts";

const toState = (r: typeof periods.$inferSelect): PeriodState => ({
  period: r.period as Period,
  status: r.status as PeriodStatus,
  snapshotVersion: r.snapshotVersion,
  closedAt: r.closedAt,
  closedBy: r.closedBy,
  reopenedAt: r.reopenedAt,
  reopenedBy: r.reopenedBy,
  reopenReason: r.reopenReason,
});

export const postgresPeriodRepository = (db: Database): PeriodRepository => ({
  async closed() {
    const rows = await db
      .select({ period: periods.period })
      .from(periods)
      .where(eq(periods.status, "closed"));
    return new Set(rows.map((r) => r.period as Period));
  },

  async all() {
    return (await db.select().from(periods).orderBy(asc(periods.period))).map(toState);
  },

  async lockForClose(tx: Transaction, period) {
    await lockKeys(tx, [periodLockKey(period)], "exclusive");
    const [row] = await tx.select().from(periods).where(eq(periods.period, period));
    return row ? toState(row) : null;
  },

  async lockShared(tx: Transaction, wanted) {
    const list = [...new Set(wanted)];
    if (list.length === 0) return new Set();
    await lockKeys(tx, list.map(periodLockKey), "shared");
    const rows = await tx
      .select({ period: periods.period })
      .from(periods)
      .where(and(inArray(periods.period, list), eq(periods.status, "closed")));
    return new Set(rows.map((r) => r.period as Period));
  },

  async markClosed(tx, period, snapshotVersion, by, at) {
    const values = { status: "closed", snapshotVersion, closedAt: at, closedBy: by };
    await tx
      .insert(periods)
      .values({ period, ...values })
      .onConflictDoUpdate({ target: periods.period, set: values });
  },

  async markReopened(tx, period, by, reason, at) {
    await tx
      .update(periods)
      .set({ status: "open", reopenedAt: at, reopenedBy: by, reopenReason: reason })
      .where(eq(periods.period, period));
  },
});
