import { sql } from "drizzle-orm";
import { check, text, uuid } from "drizzle-orm/pg-core";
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
  },
  (t) => [check("subscriptions_unit_check", sql`${t.unit} IN ('credits', 'usd')`)],
);
