import { and, between, eq, notInArray, sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import { lockKeys } from "../../../../shared/db/locks.ts";
import { type Day, newId } from "../../../../shared/kernel/index.ts";
import type {
  LineId,
  StoredDay,
  StoredLine,
  TimesheetRepository,
} from "../../application/ports.ts";
import { markExportsPending } from "./postgres-export-repository.ts";
import { dailyTimesheets, timesheetLines } from "./schema.ts";

/** Clave del bloqueo de las líneas de un día (cada pasada las rehace de una en una). */
const linesLockKey = (personId: string, day: Day): string => `timesheet-lines|${personId}|${day}`;

const minutesOf = (l: { minutesFinal: number | null; minutesSuggested: number }): number =>
  l.minutesFinal ?? l.minutesSuggested;

export const postgresTimesheetRepository = (db: Database): TimesheetRepository => ({
  async day(personId, day) {
    const [row] = await db
      .select()
      .from(dailyTimesheets)
      .where(and(eq(dailyTimesheets.personId, personId), eq(dailyTimesheets.day, day)));
    const lines = await db
      .select()
      .from(timesheetLines)
      .where(and(eq(timesheetLines.personId, personId), eq(timesheetLines.day, day)));
    const stored: StoredLine[] = lines.map((l) => ({
      id: l.id as LineId,
      chargeCodeId: l.chargeCodeId,
      minutesSuggested: l.minutesSuggested,
      minutesFinal: l.minutesFinal,
      uses: l.uses,
      windows: l.sourceWindows,
    }));
    return {
      day: row
        ? {
            day,
            status: row.status as StoredDay["status"],
            confirmedAt: row.confirmedAt,
            uses: row.uses,
            unresolved: row.unresolved,
            minutes: stored.reduce((sum, l) => sum + minutesOf(l), 0),
          }
        : null,
      lines: stored,
    };
  },

  async days(personId, from, to) {
    // Los minutos van en su propia consulta agrupada: en una subconsulta correlacionada, Drizzle
    // escribe las columnas sin su tabla y `l.day = "day"` se compara consigo misma (suma todo).
    const totals = db
      .select({
        day: timesheetLines.day,
        minutes:
          sql<number>`sum(coalesce(${timesheetLines.minutesFinal}, ${timesheetLines.minutesSuggested}))`.as(
            "minutes",
          ),
      })
      .from(timesheetLines)
      .where(and(eq(timesheetLines.personId, personId), between(timesheetLines.day, from, to)))
      .groupBy(timesheetLines.day)
      .as("totals");
    const rows = await db
      .select({
        day: dailyTimesheets.day,
        status: dailyTimesheets.status,
        confirmedAt: dailyTimesheets.confirmedAt,
        uses: dailyTimesheets.uses,
        unresolved: dailyTimesheets.unresolved,
        minutes: totals.minutes,
      })
      .from(dailyTimesheets)
      .leftJoin(totals, eq(totals.day, dailyTimesheets.day))
      .where(and(eq(dailyTimesheets.personId, personId), between(dailyTimesheets.day, from, to)));
    return new Map(
      rows.map((r) => [
        r.day as Day,
        {
          day: r.day as Day,
          status: r.status as StoredDay["status"],
          confirmedAt: r.confirmedAt,
          uses: r.uses,
          unresolved: r.unresolved,
          minutes: Number(r.minutes ?? 0),
        },
      ]),
    );
  },

  refresh: (personId, day, compute, at) =>
    db.transaction(async (tx) => {
      await lockKeys(tx, [linesLockKey(personId, day)], "exclusive");
      const [row] = await tx
        .select({ status: dailyTimesheets.status })
        .from(dailyTimesheets)
        .where(and(eq(dailyTimesheets.personId, personId), eq(dailyTimesheets.day, day)));
      // Un día confirmado tiene las horas fijas (D70): los usos tardíos no lo cambian.
      if (row?.status === "confirmed") return "confirmed" as const;
      const snapshot = await compute();
      await tx
        .insert(dailyTimesheets)
        .values({
          personId,
          day,
          status: "open",
          uses: snapshot.uses,
          unresolved: snapshot.unresolved,
          refreshedAt: at,
        })
        .onConflictDoUpdate({
          target: [dailyTimesheets.personId, dailyTimesheets.day],
          set: { uses: snapshot.uses, unresolved: snapshot.unresolved, refreshedAt: at },
        });
      const keep = snapshot.lines.map((l) => l.chargeCodeId);
      await tx
        .delete(timesheetLines)
        .where(
          and(
            eq(timesheetLines.personId, personId),
            eq(timesheetLines.day, day),
            keep.length ? notInArray(timesheetLines.chargeCodeId, keep) : undefined,
          ),
        );
      if (snapshot.lines.length) {
        await tx
          .insert(timesheetLines)
          .values(
            snapshot.lines.map((l) => ({
              id: newId<"TimesheetLine">(),
              personId,
              day,
              chargeCodeId: l.chargeCodeId,
              minutesSuggested: l.minutesSuggested,
              uses: l.uses,
              sourceWindows: [...l.windows],
              updatedAt: at,
            })),
          )
          .onConflictDoUpdate({
            target: [timesheetLines.personId, timesheetLines.day, timesheetLines.chargeCodeId],
            // El id y los minutos editados se conservan mientras la tarea siga en el día (F037).
            set: {
              minutesSuggested: sql`excluded.minutes_suggested`,
              uses: sql`excluded.uses`,
              sourceWindows: sql`excluded.source_windows`,
              updatedAt: sql`excluded.updated_at`,
            },
          });
      }
      return "refreshed" as const;
    }),

  async setMinutes(personId, day, lineId, minutes) {
    const rows = await db
      .update(timesheetLines)
      .set({ minutesFinal: minutes })
      .where(
        and(
          eq(timesheetLines.id, lineId),
          eq(timesheetLines.personId, personId),
          eq(timesheetLines.day, day),
        ),
      )
      .returning({ id: timesheetLines.id });
    return rows.length > 0;
  },

  async markConfirmed(tx, personId, day, at) {
    await tx
      .insert(dailyTimesheets)
      .values({ personId, day, status: "confirmed", confirmedAt: at, refreshedAt: at })
      .onConflictDoUpdate({
        target: [dailyTimesheets.personId, dailyTimesheets.day],
        set: { status: "confirmed", confirmedAt: at },
      });
    // Las horas del día quedan por enviar al gestor (D160).
    await markExportsPending(tx, personId, day, at);
  },

  async markOpen(tx, personId, day, at) {
    await tx
      .insert(dailyTimesheets)
      .values({ personId, day, status: "open", confirmedAt: null, refreshedAt: at })
      .onConflictDoUpdate({
        target: [dailyTimesheets.personId, dailyTimesheets.day],
        set: { status: "open", confirmedAt: null },
      });
  },
});
