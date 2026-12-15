import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { timesheetsSchema } from "../../../../shared/db/schemas.ts";
import type { WindowShare } from "../../domain/suggested-hours.ts";

const tz = { withTimezone: true } as const;

/**
 * «Horas» de cada persona y día (D62, F078): su estado y un resumen de los usos, rehecho con cada
 * cambio de imputación mientras el día está abierto. Confirmar lo escribe en la misma transacción
 * que `attribution.confirmed_days`.
 */
export const dailyTimesheets = timesheetsSchema.table(
  "daily_timesheets",
  {
    personId: uuid("person_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    status: text("status").notNull().default("open"),
    confirmedAt: timestamp("confirmed_at", tz),
    /** Usos del día y cuántos siguen «Sin tarea» (o sin imputar), en la última pasada. */
    uses: integer("uses").notNull().default(0),
    unresolved: integer("unresolved").notNull().default(0),
    refreshedAt: timestamp("refreshed_at", tz).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.personId, t.day] }),
    check("daily_timesheets_status_check", sql`${t.status} IN ('open', 'confirmed')`),
    check(
      "daily_timesheets_confirmed_check",
      sql`(${t.status} = 'confirmed') = (${t.confirmedAt} IS NOT NULL)`,
    ),
  ],
);

/**
 * Una línea por tarea y día (D71), materializada (F078): se crea, se actualiza o se borra con cada
 * cambio de imputación del día abierto. `minutes_final` (lo que edita la persona) se conserva
 * mientras la tarea siga teniendo usos ese día, también al reabrir. Lo «Sin tarea» no es línea.
 */
export const timesheetLines = timesheetsSchema.table(
  "timesheet_lines",
  {
    id: uuid("id").primaryKey(),
    personId: uuid("person_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    chargeCodeId: uuid("charge_code_id").notNull(),
    minutesSuggested: integer("minutes_suggested").notNull(),
    minutesFinal: integer("minutes_final"),
    uses: integer("uses").notNull(),
    sourceWindows: jsonb("source_windows").$type<WindowShare[]>().notNull(),
    updatedAt: timestamp("updated_at", tz).notNull(),
  },
  (t) => [
    unique("timesheet_lines_person_day_charge_code_key").on(t.personId, t.day, t.chargeCodeId),
    check(
      "timesheet_lines_minutes_check",
      sql`${t.minutesSuggested} >= 0 AND (${t.minutesFinal} IS NULL OR (${t.minutesFinal} BETWEEN 0 AND 1440 AND ${t.minutesFinal} % 15 = 0))`,
    ),
  ],
);

/**
 * Envío de cada tarea-día confirmada a Redmine (D70, D87, D160): una fila por persona, día y tarea.
 * `hours` es lo que Redmine debe tener (0: que no haya entrada de Forge); `external_id`, la entrada
 * que Forge creó o adoptó al reconciliar; `comments`, lo último que envió. Confirmar deja las filas
 * del día en `pending`; `timesheets.export` las lleva a `sent`, `failed` o `deleted`.
 */
export const timeEntryExports = timesheetsSchema.table(
  "time_entry_exports",
  {
    id: uuid("id").primaryKey(),
    personId: uuid("person_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    chargeCodeId: uuid("charge_code_id").notNull(),
    hours: numeric("hours", { precision: 6, scale: 2 }).notNull(),
    externalId: text("external_id"),
    comments: text("comments"),
    status: text("status").notNull(),
    /** `transient` (red, 5xx: lo reintenta el cron) o `rejected` (Redmine lo rechaza: 403, 422). */
    errorKind: text("error_kind"),
    error: text("error"),
    attemptedAt: timestamp("attempted_at", tz),
    sentAt: timestamp("sent_at", tz),
    updatedAt: timestamp("updated_at", tz).notNull(),
  },
  (t) => [
    unique("time_entry_exports_person_day_charge_code_key").on(t.personId, t.day, t.chargeCodeId),
    check(
      "time_entry_exports_status_check",
      sql`${t.status} IN ('pending', 'sent', 'failed', 'deleted')`,
    ),
    check(
      "time_entry_exports_error_check",
      sql`(${t.status} = 'failed') = (${t.errorKind} IS NOT NULL) AND (${t.errorKind} IS NULL OR ${t.errorKind} IN ('transient', 'rejected'))`,
    ),
    check("time_entry_exports_hours_check", sql`${t.hours} >= 0 AND ${t.hours} <= 24`),
    index("time_entry_exports_status_idx")
      .on(t.status)
      .where(sql`${t.status} IN ('pending', 'failed')`),
  ],
);
