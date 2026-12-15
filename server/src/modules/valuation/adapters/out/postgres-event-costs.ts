import { sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import { type Decimal, type Id, parseDecimal } from "../../../../shared/kernel/index.ts";

/** Coste en euros de cada uso valorado: lo mismo que `reporting.v_event_costs` (D141, D142). */
export const postgresEventCosts =
  (db: Database) =>
  async (ids: readonly Id<"UsageEvent">[]): Promise<ReadonlyMap<Id<"UsageEvent">, Decimal>> => {
    if (ids.length === 0) return new Map();
    const { rows } = await db.execute<{ id: string; cost_eur: string }>(sql`
      SELECT v.usage_event_id AS id, round(v.cost_usd * fx.usd_eur, 6)::text AS cost_eur
      FROM valuation.valuations v
      JOIN pricing.fx_rates fx ON fx.date = v.fx_rate_date
      WHERE v.usage_event_id = ANY(${`{${ids.join(",")}}`}::uuid[])`);
    const out = new Map<Id<"UsageEvent">, Decimal>();
    for (const r of rows) {
      const cost = parseDecimal(r.cost_eur);
      if (!cost) throw new Error(`Importe no válido en valuations: ${r.cost_eur}`);
      out.set(r.id as Id<"UsageEvent">, cost);
    }
    return out;
  };
