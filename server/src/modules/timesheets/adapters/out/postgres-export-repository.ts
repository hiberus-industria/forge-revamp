import { and, desc, eq, inArray, isNotNull, ne, notInArray, sql } from "drizzle-orm";
import type { Database, Transaction } from "../../../../shared/db/client.ts";
import { type Day, type Id, newId } from "../../../../shared/kernel/index.ts";
import type {
  DayExport,
  ExportErrorKind,
  ExportRepository,
  ExportStatus,
  PersonDayRef,
  PersonId,
  StoredExport,
} from "../../application/ports.ts";
import { hoursOf } from "../../domain/time-entry-export.ts";
import { dailyTimesheets, timeEntryExports, timesheetLines } from "./schema.ts";

/**
 * Al confirmar (en la misma transacción, D160): cada línea queda `pending` con sus horas, y las
 * filas de tareas que ya no tienen línea, `pending` con 0 h (su entrada de Forge se borra).
 */
export const markExportsPending = async (
  tx: Transaction,
  personId: PersonId,
  day: Day,
  at: Date,
): Promise<void> => {
  const lines = await tx
    .select({
      chargeCodeId: timesheetLines.chargeCodeId,
      minutes: sql<number>`coalesce(${timesheetLines.minutesFinal}, ${timesheetLines.minutesSuggested})`,
    })
    .from(timesheetLines)
    .where(and(eq(timesheetLines.personId, personId), eq(timesheetLines.day, day)));
  const pending = { status: "pending", errorKind: null, error: null, updatedAt: at } as const;
  if (lines.length) {
    await tx
      .insert(timeEntryExports)
      .values(
        lines.map((l) => ({
          id: newId<"TimeEntryExport">(),
          personId,
          day,
          chargeCodeId: l.chargeCodeId,
          hours: hoursOf(Number(l.minutes)).toFixed(2),
          ...pending,
        })),
      )
      .onConflictDoUpdate({
        target: [timeEntryExports.personId, timeEntryExports.day, timeEntryExports.chargeCodeId],
        set: { hours: sql`excluded.hours`, ...pending },
      });
  }
  const kept = lines.map((l) => l.chargeCodeId);
  await tx
    .update(timeEntryExports)
    .set({ hours: "0.00", ...pending })
    .where(
      and(
        eq(timeEntryExports.personId, personId),
        eq(timeEntryExports.day, day),
        ne(timeEntryExports.status, "deleted"),
        kept.length ? notInArray(timeEntryExports.chargeCodeId, kept) : undefined,
      ),
    );
};

type Row = typeof timeEntryExports.$inferSelect;

const toStored = (r: Row): StoredExport => ({
  id: r.id as Id<"TimeEntryExport">,
  chargeCodeId: r.chargeCodeId,
  hours: Number(r.hours),
  externalId: r.externalId,
  comments: r.comments,
  status: r.status as ExportStatus,
  errorKind: r.errorKind as ExportErrorKind | null,
  error: r.error,
  sentAt: r.sentAt,
});

export const postgresExportRepository = (db: Database): ExportRepository => ({
  async rows(personId, day) {
    const rows = await db
      .select()
      .from(timeEntryExports)
      .where(and(eq(timeEntryExports.personId, personId), eq(timeEntryExports.day, day)))
      .orderBy(timeEntryExports.chargeCodeId);
    return rows.map(toStored);
  },

  async record(id, result, at) {
    await db
      .update(timeEntryExports)
      .set(
        result.status === "failed"
          ? {
              status: "failed",
              errorKind: result.errorKind,
              error: result.error,
              attemptedAt: at,
              updatedAt: at,
            }
          : {
              status: result.status,
              externalId: result.externalId,
              comments: result.comments,
              errorKind: null,
              error: null,
              attemptedAt: at,
              updatedAt: at,
              ...(result.called ? { sentAt: at } : {}),
            },
      )
      .where(eq(timeEntryExports.id, id));
  },

  async pendingDays({ personId, includeRejected }) {
    const { rows } = await db.execute<{ person_id: string; day: string }>(sql`
      SELECT DISTINCT e.person_id, e.day::text AS day
      FROM ${timeEntryExports} e
      JOIN ${dailyTimesheets} d ON d.person_id = e.person_id AND d.day = e.day
      WHERE d.status = 'confirmed'
        AND (e.status = 'pending'
          OR (e.status = 'failed' AND (${includeRejected} OR e.error_kind = 'transient')))
        ${personId ? sql`AND e.person_id = ${personId}` : sql``}
      ORDER BY e.person_id, day`);
    return rows.map(
      (r): PersonDayRef => ({ personId: r.person_id as PersonId, day: r.day as Day }),
    );
  },

  async forgeEntryIds(personId, day) {
    const rows = await db
      .select({ id: timeEntryExports.externalId })
      .from(timeEntryExports)
      .where(
        and(
          eq(timeEntryExports.personId, personId),
          eq(timeEntryExports.day, day),
          isNotNull(timeEntryExports.externalId),
        ),
      );
    return rows.flatMap((r) => (r.id ? [r.id] : []));
  },

  async hasSentEntries(personId) {
    const [row] = await db
      .select({ id: timeEntryExports.id })
      .from(timeEntryExports)
      .where(
        and(
          eq(timeEntryExports.personId, personId),
          isNotNull(timeEntryExports.externalId),
          inArray(timeEntryExports.status, ["pending", "sent", "failed"]),
        ),
      )
      .limit(1);
    return row !== undefined;
  },

  async lastSentAt(personId) {
    const [row] = await db
      .select({ at: timeEntryExports.sentAt })
      .from(timeEntryExports)
      .where(and(eq(timeEntryExports.personId, personId), isNotNull(timeEntryExports.sentAt)))
      .orderBy(desc(timeEntryExports.sentAt))
      .limit(1);
    return row?.at ?? null;
  },

  async dayExports(personId, from, to) {
    const { rows } = await db.execute<{
      day: string;
      failed: boolean;
      pending: boolean;
      rejected: boolean;
    }>(sql`
      SELECT e.day::text AS day,
             bool_or(e.status = 'failed') AS failed,
             bool_or(e.status = 'pending') AS pending,
             bool_or(e.status = 'failed' AND e.error_kind = 'rejected') AS rejected
      FROM ${timeEntryExports} e
      JOIN ${dailyTimesheets} d ON d.person_id = e.person_id AND d.day = e.day
      WHERE e.person_id = ${personId} AND d.status = 'confirmed' AND e.status <> 'deleted'
        AND e.day BETWEEN ${from}::date AND ${to}::date
      GROUP BY e.day`);
    return new Map(
      rows.map((r): [Day, DayExport] => [
        r.day as Day,
        {
          status: r.failed ? "failed" : r.pending ? "pending" : "sent",
          rejected: r.rejected,
        },
      ]),
    );
  },

  async rejectedDays(personId) {
    const { rows } = await db.execute<{ day: string }>(sql`
      SELECT DISTINCT e.day::text AS day
      FROM ${timeEntryExports} e
      JOIN ${dailyTimesheets} d ON d.person_id = e.person_id AND d.day = e.day
      WHERE e.person_id = ${personId} AND d.status = 'confirmed'
        AND e.status = 'failed' AND e.error_kind = 'rejected'
      ORDER BY day`);
    return rows.map((r) => r.day as Day);
  },
});
