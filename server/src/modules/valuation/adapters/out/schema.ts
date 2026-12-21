import { sql } from "drizzle-orm";
import {
  char,
  check,
  customType,
  date,
  index,
  integer,
  numeric,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { valuationSchema } from "../../../../shared/db/schemas.ts";

const tz = { withTimezone: true } as const;
const xid8 = customType<{ data: string; driverData: string }>({ dataType: () => "xid8" });
const amount = (name: string) => numeric(name, { precision: 18, scale: 6 });

/**
 * Valoración vigente de cada consumo (07 § valuation, D117): suscripción y modelo resueltos al
 * valorar, unidades, coste y tarifa API en USD, y con qué se calcularon (invariante 8). Los euros
 * salen de `fx_rate_date`, que siempre es un tipo publicado (D141). `usage_event_id` →
 * `usage.usage_events` (FK en la migración: un módulo no importa el esquema de otro).
 */
export const valuations = valuationSchema.table(
  "valuations",
  {
    usageEventId: uuid("usage_event_id").primaryKey(),
    subscriptionId: uuid("subscription_id").notNull(),
    modelId: text("model_id"),
    units: numeric("units").notNull(),
    unit: text("unit").notNull(),
    costUsd: amount("cost_usd").notNull(),
    apiCostUsd: amount("api_cost_usd"),
    unitsMethod: text("units_method").notNull(),
    unitPriceUsd: numeric("unit_price_usd", { precision: 12, scale: 6 }),
    priceVersionId: uuid("price_version_id"),
    apiPriceVersionId: uuid("api_price_version_id"),
    fxRateDate: date("fx_rate_date", { mode: "string" }).notNull(),
    version: integer("version").notNull().default(1),
    valuedAt: timestamp("valued_at", tz).notNull(),
  },
  (t) => [
    check("valuations_unit_check", sql`${t.unit} IN ('credits', 'usd')`),
    check(
      "valuations_units_method_check",
      sql`${t.unitsMethod} IN ('reported', 'calculated', 'estimated', 'unpriced')`,
    ),
  ],
);

/** Consumos que no se pueden valorar todavía y por qué (D144); se reintentan en cada pasada. */
export const pendingValuations = valuationSchema.table(
  "pending_valuations",
  {
    usageEventId: uuid("usage_event_id").primaryKey(),
    reason: text("reason").notNull(),
    /** Alias por decidir (`model_pending`): el efecto de cada modelo en Catálogo. */
    modelAliasId: uuid("model_alias_id"),
    since: timestamp("since", tz).notNull(),
    lastTriedAt: timestamp("last_tried_at", tz).notNull(),
  },
  (t) => [
    check(
      "pending_valuations_reason_check",
      sql`${t.reason} IN ('no_subscription', 'model_pending', 'no_price', 'no_unit_price', 'no_fx')`,
    ),
    index("pending_valuations_alias_idx").on(t.modelAliasId),
  ],
);

/** Hasta dónde ha leído la valoración la lista de cambios de los consumos (D143). Una fila. */
export const valueCursor = valuationSchema.table(
  "value_cursor",
  {
    id: smallint("id").primaryKey().default(1),
    changeXid: xid8("change_xid").notNull(),
    usageEventId: uuid("usage_event_id").notNull(),
  },
  (t) => [check("value_cursor_single_row", sql`${t.id} = 1`)],
);

/**
 * Importes congelados de cada mes cerrado (D21, D55, D195): una versión por cierre (recerrar = +1).
 * Las filas con `adjusts_period` son los «Ajustes de meses anteriores» que publica este cierre
 * (D194). Persona, cliente, proyecto, partida e issue son ids de otros módulos (sin FK).
 */
export const periodSnapshots = valuationSchema.table(
  "period_snapshots",
  {
    period: char("period", { length: 7 }).notNull(),
    snapshotVersion: integer("snapshot_version").notNull(),
    adjustsPeriod: char("adjusts_period", { length: 7 }),
    personId: uuid("person_id").notNull(),
    clientId: uuid("client_id"),
    projectId: uuid("project_id"),
    chargeCodeId: uuid("charge_code_id"),
    workItemId: uuid("work_item_id"),
    subscriptionId: uuid("subscription_id").notNull(),
    modelId: text("model_id"),
    toolKind: text("tool_kind").notNull(),
    units: numeric("units").notNull(),
    costUsd: amount("cost_usd").notNull(),
    costEur: amount("cost_eur").notNull(),
    apiCostEur: amount("api_cost_eur"),
    events: integer("events").notNull(),
    /** Usos con un modelo sin precio (D103): a 0 € en el informe, con su nota. */
    unpricedEvents: integer("unpriced_events").notNull(),
  },
  (t) => [
    unique("period_snapshots_row_unique")
      .on(
        t.period,
        t.snapshotVersion,
        t.adjustsPeriod,
        t.personId,
        t.clientId,
        t.projectId,
        t.chargeCodeId,
        t.workItemId,
        t.subscriptionId,
        t.modelId,
        t.toolKind,
      )
      .nullsNotDistinct(),
    index("period_snapshots_adjusts_idx").on(t.adjustsPeriod),
  ],
);

/**
 * Horas de Redmine de cada tarea en un mes cerrado, congeladas al cerrar (D195): la columna de
 * horas y los €/h IA del informe. Sin ajustes posteriores.
 */
export const periodSnapshotHours = valuationSchema.table(
  "period_snapshot_hours",
  {
    period: char("period", { length: 7 }).notNull(),
    snapshotVersion: integer("snapshot_version").notNull(),
    clientId: uuid("client_id").notNull(),
    projectId: uuid("project_id").notNull(),
    chargeCodeId: uuid("charge_code_id"),
    hours: numeric("hours", { precision: 10, scale: 2 }).notNull(),
  },
  (t) => [
    unique("period_snapshot_hours_row_unique")
      .on(t.period, t.snapshotVersion, t.projectId, t.chargeCodeId)
      .nullsNotDistinct(),
  ],
);
