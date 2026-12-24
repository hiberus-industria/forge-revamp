import { and, asc, count, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import type { Database, Transaction } from "../../../../shared/db/client.ts";
import {
  type Day,
  formatDecimal,
  type Id,
  type Period,
  parseDecimal,
  plainDecimal,
} from "../../../../shared/kernel/index.ts";
import type { SubscriptionId } from "../../../pricing/index.ts";
import type { ChangeCursor } from "../../../usage/index.ts";
import type { UsageEventId, ValuationRepository } from "../../application/ports.ts";
import {
  AMOUNT_SCALE,
  type Pending,
  type PendingReason,
  type Valuation,
} from "../../domain/valuation.ts";
import { pendingValuations, valuations, valueCursor } from "./schema.ts";

type Row = typeof valuations.$inferSelect;

/** `numeric` de Postgres → el texto que produce el dominio (sin ceros de escala o con 6). */
const plain = (v: string): string => {
  const d = parseDecimal(v);
  return d ? plainDecimal(d) : v;
};
const amount = (v: string): string => {
  const d = parseDecimal(v);
  return d ? formatDecimal(d, AMOUNT_SCALE) : v;
};

const toValuation = (r: Row): Valuation => ({
  subscriptionId: r.subscriptionId,
  modelId: r.modelId,
  units: plain(r.units),
  unit: r.unit as Valuation["unit"],
  costUsd: amount(r.costUsd),
  apiCostUsd: r.apiCostUsd === null ? null : amount(r.apiCostUsd),
  unitsMethod: r.unitsMethod as Valuation["unitsMethod"],
  unitPriceUsd: r.unitPriceUsd === null ? null : plain(r.unitPriceUsd),
  priceVersionId: r.priceVersionId,
  apiPriceVersionId: r.apiPriceVersionId,
  fxRateDate: r.fxRateDate as Day,
});

/** Bloqueo compartido de los meses y los que están cerrados (periods.guard, D193). */
type ClosedGuard = (tx: Transaction, periods: Iterable<Period>) => Promise<Set<Period>>;

export const postgresValuationRepository = (
  db: Database,
  guard: ClosedGuard | null = null,
): ValuationRepository => ({
  async cursor() {
    const [row] = await db.select().from(valueCursor).where(eq(valueCursor.id, 1));
    return row ? { xid: row.changeXid, id: row.usageEventId as Id<"UsageEvent"> } : null;
  },

  async current(ids) {
    if (ids.length === 0) return { valuations: new Map(), pending: new Map() };
    const list = [...ids];
    const [rows, pendingRows] = await Promise.all([
      db.select().from(valuations).where(inArray(valuations.usageEventId, list)),
      db.select().from(pendingValuations).where(inArray(pendingValuations.usageEventId, list)),
    ]);
    return {
      valuations: new Map(rows.map((r) => [r.usageEventId as UsageEventId, toValuation(r)])),
      pending: new Map(
        pendingRows.map((r) => [
          r.usageEventId as UsageEventId,
          { reason: r.reason as PendingReason, aliasId: r.modelAliasId } satisfies Pending,
        ]),
      ),
    };
  },

  async apply({ valued, pending, retried, cursor, openPeriod }, at) {
    return db.transaction(async (tx) => {
      if (openPeriod && guard && (await guard(tx, [openPeriod])).has(openPeriod)) return false;
      if (valued.length) {
        await tx
          .insert(valuations)
          .values(
            valued.map(({ id, valuation: v }) => ({
              usageEventId: id,
              ...v,
              version: 1,
              valuedAt: at,
            })),
          )
          .onConflictDoUpdate({
            target: valuations.usageEventId,
            set: {
              subscriptionId: sql`excluded.subscription_id`,
              modelId: sql`excluded.model_id`,
              units: sql`excluded.units`,
              unit: sql`excluded.unit`,
              costUsd: sql`excluded.cost_usd`,
              apiCostUsd: sql`excluded.api_cost_usd`,
              unitsMethod: sql`excluded.units_method`,
              unitPriceUsd: sql`excluded.unit_price_usd`,
              priceVersionId: sql`excluded.price_version_id`,
              apiPriceVersionId: sql`excluded.api_price_version_id`,
              fxRateDate: sql`excluded.fx_rate_date`,
              version: sql`${valuations.version} + 1`,
              valuedAt: sql`excluded.valued_at`,
            },
          });
        await tx.delete(pendingValuations).where(
          inArray(
            pendingValuations.usageEventId,
            valued.map((v) => v.id),
          ),
        );
      }
      if (pending.length) {
        const ids = pending.map((p) => p.id);
        // Lo que ya no se puede valorar deja de tener valoración vigente.
        await tx.delete(valuations).where(inArray(valuations.usageEventId, ids));
        await tx
          .insert(pendingValuations)
          .values(
            pending.map(({ id, pending: p }) => ({
              usageEventId: id,
              reason: p.reason,
              modelAliasId: p.aliasId,
              since: at,
              lastTriedAt: at,
            })),
          )
          .onConflictDoUpdate({
            target: pendingValuations.usageEventId,
            set: {
              reason: sql`excluded.reason`,
              modelAliasId: sql`excluded.model_alias_id`,
              lastTriedAt: sql`excluded.last_tried_at`,
            },
          });
      }
      if (retried.length) {
        await tx
          .update(pendingValuations)
          .set({ lastTriedAt: at })
          .where(inArray(pendingValuations.usageEventId, [...retried]));
      }
      if (cursor) await saveCursor(tx, cursor);
      return true;
    });
  },

  async pendingIds(afterId, limit) {
    const rows = await db
      .select({ id: pendingValuations.usageEventId })
      .from(pendingValuations)
      .where(afterId ? gt(pendingValuations.usageEventId, afterId) : undefined)
      .orderBy(asc(pendingValuations.usageEventId))
      .limit(limit);
    return rows.map((r) => r.id as UsageEventId);
  },

  async pendingByReason() {
    const rows = await db
      .select({ reason: pendingValuations.reason, n: count() })
      .from(pendingValuations)
      .groupBy(pendingValuations.reason);
    return new Map(rows.map((r) => [r.reason as PendingReason, r.n]));
  },

  async pendingByAlias() {
    const rows = await db
      .select({ aliasId: pendingValuations.modelAliasId, n: count() })
      .from(pendingValuations)
      .where(
        and(
          eq(pendingValuations.reason, "model_pending"),
          isNotNull(pendingValuations.modelAliasId),
        ),
      )
      .groupBy(pendingValuations.modelAliasId);
    return new Map(rows.map((r) => [r.aliasId as string, r.n]));
  },

  async mainSubscription({ raw, toolKind }) {
    // Se cuentan los usos, no las valoraciones: los de un modelo por decidir aún no la tienen. El
    // canal exacto gana al comodín (D117), y el alias propio de una herramienta, al general.
    const { rows } = await db.execute<{ id: string }>(sql`
      SELECT coalesce(exact.subscription_id, any_provider.subscription_id) AS id
      FROM usage.usage_events e
      LEFT JOIN usage.channel_mappings exact
        ON exact.tool_kind = e.tool_kind AND exact.provider_raw = e.provider_raw
      LEFT JOIN usage.channel_mappings any_provider
        ON any_provider.tool_kind = e.tool_kind AND any_provider.provider_raw = '*'
      WHERE e.model_raw = ${raw}
        AND coalesce(exact.subscription_id, any_provider.subscription_id) IS NOT NULL
        AND ${
          toolKind === null
            ? sql`NOT EXISTS (SELECT 1 FROM pricing.model_aliases own
                WHERE own.raw = e.model_raw AND own.tool_kind = e.tool_kind)`
            : sql`e.tool_kind = ${toolKind}`
        }
      GROUP BY 1
      ORDER BY count(*) DESC, 1
      LIMIT 1`);
    return (rows[0]?.id ?? null) as SubscriptionId | null;
  },
});

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

const saveCursor = async (tx: Tx, cursor: ChangeCursor): Promise<void> => {
  await tx
    .insert(valueCursor)
    .values({ id: 1, changeXid: cursor.xid, usageEventId: cursor.id })
    .onConflictDoUpdate({
      target: valueCursor.id,
      set: { changeXid: cursor.xid, usageEventId: cursor.id },
    });
};
