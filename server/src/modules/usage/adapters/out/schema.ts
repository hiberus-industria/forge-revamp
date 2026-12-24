import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  check,
  customType,
  index,
  integer,
  numeric,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { usageSchema } from "../../../../shared/db/schemas.ts";

const tz = { withTimezone: true } as const;
/** Id de transacción de 64 bits de Postgres (no da la vuelta); el driver lo devuelve como texto. */
const xid8 = customType<{ data: string; driverData: string }>({ dataType: () => "xid8" });
const tokens = (name: string) => bigint(name, { mode: "number" }).notNull();

/**
 * Canales que registra Forge (D58) y su suscripción (D117). Seed por migración, sin edición desde la
 * SPA (D96). `provider_raw = '*'` es el comodín de la herramienta; la entrada exacta gana.
 * `subscription_id` → `pricing.subscriptions` (la FK se declara en la migración del seed: un módulo
 * no importa el esquema de otro).
 */
export const channelMappings = usageSchema.table(
  "channel_mappings",
  {
    toolKind: text("tool_kind").notNull(),
    providerRaw: text("provider_raw").notNull(),
    subscriptionId: uuid("subscription_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.toolKind, t.providerRaw] })],
);

/** Sesión de un harness en un dispositivo. Sin título: opt-in fuera del MVP (D80). */
export const sessions = usageSchema.table(
  "sessions",
  {
    id: uuid("id").primaryKey(),
    deviceId: uuid("device_id").notNull(),
    toolKind: text("tool_kind").notNull(),
    externalId: text("external_id").notNull(),
    /** Sesión padre de un subagente (D109); texto, no FK: el padre puede llegar después. */
    parentExternalId: text("parent_external_id"),
    startedAt: timestamp("started_at", tz).notNull(),
    lastEventAt: timestamp("last_event_at", tz).notNull(),
  },
  (t) => [unique("sessions_device_tool_external_key").on(t.deviceId, t.toolKind, t.externalId)],
);

/**
 * Un consumo tal como se observó (D117): unidades brutas, sin suscripción, modelo canónico ni
 * dinero. `person_id` y `device_id` son de `identity` (sin FK entre módulos).
 */
export const usageEvents = usageSchema.table(
  "usage_events",
  {
    id: uuid("id").primaryKey(),
    /** Hash determinista del contrato (D110); solo para deduplicar en la ingesta. */
    eventId: text("event_id").notNull().unique(),
    personId: uuid("person_id").notNull(),
    deviceId: uuid("device_id").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    toolKind: text("tool_kind").notNull(),
    toolVersion: text("tool_version"),
    providerRaw: text("provider_raw").notNull(),
    modelRaw: text("model_raw").notNull(),
    occurredAt: timestamp("occurred_at", tz).notNull(),
    /** `AAAA-MM` en Europe/Madrid. */
    period: char("period", { length: 7 }).notNull(),
    tokInput: tokens("tok_input"),
    tokOutput: tokens("tok_output"),
    tokCacheRead: tokens("tok_cache_read"),
    tokCacheWrite5m: tokens("tok_cache_write_5m"),
    tokCacheWrite1h: tokens("tok_cache_write_1h"),
    tokReasoning: tokens("tok_reasoning"),
    /** Lo que reporta el harness, sin redondear (la valoración redondea, 06). */
    reportedCostUsd: numeric("reported_cost_usd"),
    reportedCredits: numeric("reported_credits"),
    ctxRepo: text("ctx_repo"),
    ctxBranch: text("ctx_branch"),
    /** Relativa al home; agrupa lo pendiente en «Horas». */
    ctxPath: text("ctx_path"),
    ctxPathKind: text("ctx_path_kind"),
    speed: text("speed").notNull().default("standard"),
    parserRev: integer("parser_rev").notNull(),
    durationMs: bigint("duration_ms", { mode: "number" }),
    estimated: boolean("estimated").notNull(),
    ingestedAt: timestamp("ingested_at", tz).notNull(),
    initiator: text("initiator"),
    effort: text("effort"),
    contextLimit: integer("context_limit"),
    /** Última sustitución de medidas por un `parserRev` mayor (D56); antes/después en audit_log. */
    measuresReplacedAt: timestamp("measures_replaced_at", tz),
    /**
     * Transacción que guardó el consumo o sustituyó sus medidas (D143): la lista de cambios que
     * leen la valoración y la imputación con su cursor.
     */
    changeXid: xid8("change_xid").notNull().default(sql`pg_current_xact_id()`),
  },
  (t) => [
    index("usage_events_person_occurred_idx").on(t.personId, t.occurredAt),
    index("usage_events_period_idx").on(t.period),
    index("usage_events_repo_branch_idx").on(t.ctxRepo, t.ctxBranch),
    index("usage_events_session_idx").on(t.sessionId),
    index("usage_events_change_idx").on(t.changeXid, t.id),
    check("usage_events_speed_check", sql`${t.speed} IN ('standard', 'fast')`),
    check(
      "usage_events_path_kind_check",
      sql`${t.ctxPathKind} IS NULL OR ${t.ctxPathKind} IN ('posix', 'windows', 'wsl')`,
    ),
    check(
      "usage_events_initiator_check",
      sql`${t.initiator} IS NULL OR ${t.initiator} IN ('user', 'agent', 'subagent', 'compaction')`,
    ),
    check(
      "usage_events_effort_check",
      sql`${t.effort} IS NULL OR ${t.effort} IN ('low', 'medium', 'high', 'max')`,
    ),
  ],
);
