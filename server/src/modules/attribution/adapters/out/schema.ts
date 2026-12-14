import { sql } from "drizzle-orm";
import {
  check,
  customType,
  date,
  index,
  integer,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { attributionSchema } from "../../../../shared/db/schemas.ts";

const tz = { withTimezone: true } as const;
const xid8 = customType<{ data: string; driverData: string }>({ dataType: () => "xid8" });

/**
 * Imputación vigente de cada consumo (05, 07 § attribution): partida e issue por separado (D98),
 * cada una con su origen, y si está congelada por un día confirmado (D70). `usage_event_id`,
 * `charge_code_id` y `work_item_id` → otros módulos (FK en la migración).
 */
export const attributions = attributionSchema.table(
  "attributions",
  {
    usageEventId: uuid("usage_event_id").primaryKey(),
    status: text("status").notNull(),
    source: text("source"),
    chargeCodeId: uuid("charge_code_id"),
    workItemId: uuid("work_item_id"),
    workItemSource: text("work_item_source"),
    frozenAt: timestamp("frozen_at", tz),
    version: integer("version").notNull().default(1),
    resolvedAt: timestamp("resolved_at", tz).notNull(),
  },
  (t) => [
    check("attributions_status_check", sql`${t.status} IN ('resolved', 'unresolved')`),
    check(
      "attributions_source_check",
      sql`${t.source} IN ('manual', 'active_context', 'work_item')`,
    ),
    check(
      "attributions_work_item_source_check",
      sql`${t.workItemSource} IN ('manual', 'active_context', 'branch')`,
    ),
    // Invariante 3: resuelta ⇔ una partida con su origen.
    check(
      "attributions_resolved_check",
      sql`(${t.status} = 'resolved') = (${t.chargeCodeId} IS NOT NULL AND ${t.source} IS NOT NULL)`,
    ),
    check(
      "attributions_work_item_check",
      sql`(${t.workItemId} IS NULL) = (${t.workItemSource} IS NULL)`,
    ),
    index("attributions_charge_code_idx").on(t.chargeCodeId),
    index("attributions_work_item_idx").on(t.workItemId),
    // Red de seguridad del barrido: los sin resolver y sin congelar.
    index("attributions_unresolved_idx")
      .on(t.usageEventId)
      .where(sql`${t.status} = 'unresolved' AND ${t.frozenAt} IS NULL`),
  ],
);

/** Asignaciones manuales de «Horas» (D70): issue y tarea por separado (D98), al menos una. */
export const manualAssignments = attributionSchema.table(
  "manual_assignments",
  {
    usageEventId: uuid("usage_event_id").primaryKey(),
    chargeCodeId: uuid("charge_code_id"),
    workItemId: uuid("work_item_id"),
    byPersonId: uuid("by_person_id").notNull(),
    at: timestamp("at", tz).notNull(),
  },
  (t) => [
    check(
      "manual_assignments_target_check",
      sql`${t.chargeCodeId} IS NOT NULL OR ${t.workItemId} IS NOT NULL`,
    ),
  ],
);

/** «Ahora estoy con X» (`forge use`, D5): una tarea o una issue, con su ventana. */
export const activeContexts = attributionSchema.table(
  "active_contexts",
  {
    id: uuid("id").primaryKey(),
    personId: uuid("person_id").notNull(),
    deviceId: uuid("device_id"),
    chargeCodeId: uuid("charge_code_id"),
    workItemId: uuid("work_item_id"),
    startsAt: timestamp("starts_at", tz).notNull(),
    endsAt: timestamp("ends_at", tz),
  },
  (t) => [
    check(
      "active_contexts_target_check",
      sql`(${t.chargeCodeId} IS NULL) <> (${t.workItemId} IS NULL)`,
    ),
    index("active_contexts_person_idx").on(t.personId, t.startsAt),
  ],
);

/** Días confirmados (D70): sus usos no cambian de destino hasta reabrirlos. */
export const confirmedDays = attributionSchema.table(
  "confirmed_days",
  {
    personId: uuid("person_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    confirmedAt: timestamp("confirmed_at", tz).notNull(),
  },
  (t) => [primaryKey({ columns: [t.personId, t.day] })],
);

/** Hasta dónde ha leído la imputación la lista de cambios de los consumos (D143). Una fila. */
export const resolveCursor = attributionSchema.table(
  "resolve_cursor",
  {
    id: smallint("id").primaryKey().default(1),
    changeXid: xid8("change_xid").notNull(),
    usageEventId: uuid("usage_event_id").notNull(),
  },
  (t) => [check("resolve_cursor_single_row", sql`${t.id} = 1`)],
);
