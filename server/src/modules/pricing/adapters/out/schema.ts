import { sql } from "drizzle-orm";
import {
  boolean,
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
import { pricingSchema } from "../../../../shared/db/schemas.ts";

/**
 * Formas en que Hiberus paga el uso de modelos (D81). P1.3a crea la tabla con su seed (la necesita
 * `usage.channel_mappings`); P2.1b completa el módulo (precios por crédito, modelos, alias…).
 */
export const subscriptions = pricingSchema.table(
  "subscriptions",
  {
    id: uuid("id").primaryKey(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    unit: text("unit").notNull(),
    /** Proveedor de models.dev con el que se valora si no hay coste reportado. */
    fallbackPriceProvider: text("fallback_price_provider"),
    /** Valorar siempre los tokens a tarifa API, incluso si hay un importe reportado. */
    useApiPrice: boolean("use_api_price").notNull().default(false),
  },
  (t) => [
    check("subscriptions_unit_check", sql`${t.unit} IN ('credits', 'usd')`),
    check(
      "subscriptions_api_price_check",
      sql`NOT ${t.useApiPrice} OR (${t.unit} = 'usd' AND ${t.fallbackPriceProvider} IS NULL)`,
    ),
  ],
);

const tz = { withTimezone: true } as const;

/** Precio por crédito de una suscripción `credits`, fechado (D81). */
export const subscriptionUnitPrices = pricingSchema.table(
  "subscription_unit_prices",
  {
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => subscriptions.id),
    unitPriceUsd: numeric("unit_price_usd", { precision: 12, scale: 6 }).notNull(),
    validFrom: date("valid_from", { mode: "string" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.subscriptionId, t.validFrom] })],
);

/**
 * Lo que publica la fuente de precios (models.dev) de cada modelo en cada proveedor (D139): la
 * coincidencia automática de alias busca por `match_key`, y `last_seen_on` dice si sigue publicado
 * (un modelo que desaparece se conserva, D137).
 */
export const catalogModels = pricingSchema.table(
  "catalog_models",
  {
    provider: text("provider").notNull(),
    modelKey: text("model_key").notNull(),
    /** `normalizeModelKey(model_key)`. */
    matchKey: text("match_key").notNull(),
    /** Modelo canónico (`anthropic/claude-sonnet-5.5`). */
    modelId: text("model_id").notNull(),
    canonicalRaw: text("canonical_raw").notNull(),
    canonicalDeclared: boolean("canonical_declared").notNull(),
    name: text("name").notNull(),
    openWeights: boolean("open_weights").notNull(),
    contextWindow: integer("context_window"),
    priced: boolean("priced").notNull(),
    lastSeenOn: date("last_seen_on", { mode: "string" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.provider, t.modelKey] }),
    index("catalog_models_match_key_idx").on(t.matchKey),
    index("catalog_models_model_id_idx").on(t.modelId),
  ],
);

/** Modelos canónicos que ha usado alguien (07 § pricing). */
export const models = pricingSchema.table("models", {
  id: text("id").primaryKey(),
  vendor: text("vendor").notNull(),
  displayName: text("display_name").notNull(),
  apiPriceProvider: text("api_price_provider").notNull(),
  fastModeMultiplier: numeric("fast_mode_multiplier").notNull().default("2"),
  contextWindow: integer("context_window"),
});

export const modelAliases = pricingSchema.table(
  "model_aliases",
  {
    id: uuid("id").primaryKey(),
    raw: text("raw").notNull(),
    toolKind: text("tool_kind"),
    modelId: text("model_id").references(() => models.id),
    status: text("status").notNull(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    unique("model_aliases_raw_tool_unique").on(t.raw, t.toolKind).nullsNotDistinct(),
    check(
      "model_aliases_status_check",
      sql`${t.status} IN ('auto', 'confirmed', 'pending', 'unpriced')`,
    ),
    check(
      "model_aliases_model_check",
      sql`(${t.status} IN ('auto', 'confirmed')) = (${t.modelId} IS NOT NULL)`,
    ),
    index("model_aliases_status_idx").on(t.status),
  ],
);

/** Precio de un modelo en un proveedor desde un día (06, D137); solo se añade si cambia. */
export const priceVersions = pricingSchema.table(
  "price_versions",
  {
    id: uuid("id").primaryKey(),
    provider: text("provider").notNull(),
    modelKey: text("model_key").notNull(),
    input: numeric("input").notNull(),
    output: numeric("output").notNull(),
    cacheRead: numeric("cache_read"),
    cacheWrite: numeric("cache_write"),
    cacheWrite1h: numeric("cache_write_1h"),
    reasoning: numeric("reasoning"),
    over200k: jsonb("over_200k"),
    tiers: jsonb("tiers"),
    validFrom: date("valid_from", { mode: "string" }).notNull(),
    /** sha256 de la huella del precio: así se compara con la última versión. */
    sourceHash: text("source_hash").notNull(),
  },
  (t) => [unique("price_versions_unique").on(t.provider, t.modelKey, t.validFrom)],
);

/** Tipo de cambio USD→EUR de cada día (06 § Conversión a EUR, D137). */
export const fxRates = pricingSchema.table(
  "fx_rates",
  {
    date: date("date", { mode: "string" }).primaryKey(),
    usdEur: numeric("usd_eur", { precision: 12, scale: 6 }).notNull(),
    source: text("source").notNull(),
  },
  (t) => [check("fx_rates_source_check", sql`${t.source} IN ('published', 'carried')`)],
);
