import { createHash } from "node:crypto";
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import { type Day, newId } from "../../../../shared/kernel/index.ts";
import type { PricingRepository } from "../../application/ports.ts";
import type { FxRate } from "../../domain/fx.ts";
import {
  type AliasStatus,
  type CatalogModel,
  canonicalModelId,
  type Model,
  type ModelAlias,
  type ModelAliasId,
  type ModelId,
  normalizeModelKey,
} from "../../domain/model.ts";
import {
  type CatalogPrice,
  type PriceVersion,
  type PriceVersionId,
  priceFingerprint,
  priceKey,
} from "../../domain/price.ts";
import type { Subscription, SubscriptionId, UnitPrice } from "../../domain/subscription.ts";
import {
  catalogModels,
  fxRates,
  modelAliases,
  models,
  priceVersions,
  subscriptions,
  subscriptionUnitPrices,
} from "./schema.ts";

/** Filas por sentencia en las escrituras masivas (el catálogo tiene ~10 000 modelos). */
const CHUNK = 1000;

const chunks = <T>(items: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
};

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

type CatalogRow = typeof catalogModels.$inferSelect;
type AliasRow = typeof modelAliases.$inferSelect;
type PriceRow = typeof priceVersions.$inferSelect;
type ModelRow = typeof models.$inferSelect;

const toCatalog = (r: CatalogRow): CatalogModel => ({
  provider: r.provider,
  modelKey: r.modelKey,
  canonicalRaw: r.canonicalRaw,
  canonicalDeclared: r.canonicalDeclared,
  name: r.name,
  openWeights: r.openWeights,
  contextWindow: r.contextWindow,
  priced: r.priced,
});

const toAlias = (r: AliasRow): ModelAlias => ({
  id: r.id as ModelAliasId,
  raw: r.raw,
  toolKind: r.toolKind,
  modelId: r.modelId as ModelId | null,
  status: r.status as AliasStatus,
});

const toModel = (r: ModelRow): Model => ({
  id: r.id as ModelId,
  vendor: r.vendor,
  displayName: r.displayName,
  apiPriceProvider: r.apiPriceProvider,
  fastModeMultiplier: r.fastModeMultiplier,
  contextWindow: r.contextWindow,
});

const toPrice = (r: PriceRow): PriceVersion => ({
  id: r.id as PriceVersionId,
  provider: r.provider,
  modelKey: r.modelKey,
  validFrom: r.validFrom as Day,
  components: {
    input: r.input,
    output: r.output,
    cacheRead: r.cacheRead,
    cacheWrite: r.cacheWrite,
    cacheWrite1h: r.cacheWrite1h,
    reasoning: r.reasoning,
    over200k: r.over200k,
    tiers: r.tiers,
  },
});

/** Postgres devuelve `numeric` con los ceros de su escala (`0.010000`); el dominio los quiere sin ellos. */
const trimDecimal = (value: string): string =>
  value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;

const toSubscription = (r: typeof subscriptions.$inferSelect): Subscription => ({
  id: r.id as SubscriptionId,
  code: r.code,
  name: r.name,
  unit: r.unit as Subscription["unit"],
  fallbackPriceProvider: r.fallbackPriceProvider,
  paidByCompany: r.paidByCompany,
});

const toUnitPrice = (r: typeof subscriptionUnitPrices.$inferSelect): UnitPrice => ({
  subscriptionId: r.subscriptionId as SubscriptionId,
  unitPriceUsd: trimDecimal(r.unitPriceUsd),
  validFrom: r.validFrom as Day,
});

export const postgresPricingRepository = (db: Database): PricingRepository => ({
  async upsertCatalog(entries, day) {
    for (const part of chunks(entries)) {
      await db
        .insert(catalogModels)
        .values(
          part.map((m) => ({
            provider: m.provider,
            modelKey: m.modelKey,
            matchKey: normalizeModelKey(m.modelKey),
            modelId: canonicalModelId(m.canonicalRaw),
            canonicalRaw: m.canonicalRaw,
            canonicalDeclared: m.canonicalDeclared,
            name: m.name,
            openWeights: m.openWeights,
            contextWindow: m.contextWindow,
            priced: m.priced,
            lastSeenOn: day,
          })),
        )
        .onConflictDoUpdate({
          target: [catalogModels.provider, catalogModels.modelKey],
          set: {
            matchKey: sql`excluded.match_key`,
            modelId: sql`excluded.model_id`,
            canonicalRaw: sql`excluded.canonical_raw`,
            canonicalDeclared: sql`excluded.canonical_declared`,
            name: sql`excluded.name`,
            openWeights: sql`excluded.open_weights`,
            contextWindow: sql`excluded.context_window`,
            priced: sql`excluded.priced`,
            lastSeenOn: sql`excluded.last_seen_on`,
          },
        });
    }
  },

  async catalogByMatchKey(matchKey) {
    const rows = await db.select().from(catalogModels).where(eq(catalogModels.matchKey, matchKey));
    return rows.map(toCatalog);
  },

  async catalogByModel(id) {
    const rows = await db.select().from(catalogModels).where(eq(catalogModels.modelId, id));
    return rows.map(toCatalog);
  },

  async searchCatalog(query, limit) {
    const pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await db
      .selectDistinctOn([catalogModels.modelId], {
        id: catalogModels.modelId,
        name: catalogModels.name,
      })
      .from(catalogModels)
      .where(or(ilike(catalogModels.modelId, pattern), ilike(catalogModels.name, pattern)))
      // Por modelo, el nombre que da su fabricante si lo publica.
      .orderBy(
        catalogModels.modelId,
        sql`${catalogModels.provider} <> split_part(${catalogModels.modelId}, '/', 1)`,
        catalogModels.provider,
      )
      .limit(limit);
    return rows.map((r) => ({ id: r.id as ModelId, name: r.name }));
  },

  async providersSeenOn(day) {
    const rows = await db
      .selectDistinct({ provider: catalogModels.provider })
      .from(catalogModels)
      .where(eq(catalogModels.lastSeenOn, day));
    return new Set(rows.map((r) => r.provider));
  },

  async latestPriceFingerprints() {
    const rows = await db
      .selectDistinctOn([priceVersions.provider, priceVersions.modelKey])
      .from(priceVersions)
      .orderBy(priceVersions.provider, priceVersions.modelKey, desc(priceVersions.validFrom));
    return new Map(
      rows.map((r) => [priceKey(r.provider, r.modelKey), priceFingerprint(toPrice(r).components)]),
    );
  },

  async insertPriceVersions(prices: readonly CatalogPrice[], validFrom) {
    let inserted = 0;
    for (const part of chunks(prices)) {
      const rows = await db
        .insert(priceVersions)
        .values(
          part.map((p) => ({
            id: newId<"PriceVersion">(),
            provider: p.provider,
            modelKey: p.modelKey,
            input: p.components.input,
            output: p.components.output,
            cacheRead: p.components.cacheRead,
            cacheWrite: p.components.cacheWrite,
            cacheWrite1h: p.components.cacheWrite1h,
            reasoning: p.components.reasoning,
            over200k: p.components.over200k ?? null,
            tiers: p.components.tiers ?? null,
            validFrom,
            sourceHash: sha256(priceFingerprint(p.components)),
          })),
        )
        // El mismo día, un segundo cambio sustituye al primero: vale lo último que publicó la fuente.
        .onConflictDoUpdate({
          target: [priceVersions.provider, priceVersions.modelKey, priceVersions.validFrom],
          set: {
            input: sql`excluded.input`,
            output: sql`excluded.output`,
            cacheRead: sql`excluded.cache_read`,
            cacheWrite: sql`excluded.cache_write`,
            cacheWrite1h: sql`excluded.cache_write_1h`,
            reasoning: sql`excluded.reasoning`,
            over200k: sql`excluded.over_200k`,
            tiers: sql`excluded.tiers`,
            sourceHash: sql`excluded.source_hash`,
          },
        })
        .returning({ id: priceVersions.id });
      inserted += rows.length;
    }
    return inserted;
  },

  async hasPriceVersions() {
    const rows = await db.select({ id: priceVersions.id }).from(priceVersions).limit(1);
    return rows.length > 0;
  },

  async priceVersions(provider, modelId) {
    // La clave del modelo en ese proveedor; si tiene varias (con y sin fecha), la más corta.
    const [entry] = await db
      .select({ modelKey: catalogModels.modelKey })
      .from(catalogModels)
      .where(and(eq(catalogModels.provider, provider), eq(catalogModels.modelId, modelId)))
      .orderBy(sql`length(${catalogModels.modelKey})`, catalogModels.modelKey)
      .limit(1);
    if (!entry) return [];
    const rows = await db
      .select()
      .from(priceVersions)
      .where(and(eq(priceVersions.provider, provider), eq(priceVersions.modelKey, entry.modelKey)))
      .orderBy(asc(priceVersions.validFrom));
    return rows.map(toPrice);
  },

  async fxDays(from, to) {
    const rows = await db
      .select({ date: fxRates.date })
      .from(fxRates)
      .where(and(gte(fxRates.date, from), lte(fxRates.date, to)));
    return new Set(rows.map((r) => r.date as Day));
  },

  async upsertFxRates(rates: readonly FxRate[]) {
    let written = 0;
    for (const part of chunks(rates)) {
      const rows = await db
        .insert(fxRates)
        .values(part.map((r) => ({ date: r.day, usdEur: r.usdEur, source: r.source })))
        // Un día arrastrado lo sustituye el publicado; uno publicado no cambia (D137).
        .onConflictDoUpdate({
          target: fxRates.date,
          set: { usdEur: sql`excluded.usd_eur`, source: sql`excluded.source` },
          setWhere: sql`${fxRates.source} = 'carried' AND (excluded.source = 'published' OR excluded.usd_eur <> ${fxRates.usdEur})`,
        })
        .returning({ date: fxRates.date });
      written += rows.length;
    }
    return written;
  },

  async fxRateAt(day) {
    const [row] = await db
      .select()
      .from(fxRates)
      .where(lte(fxRates.date, day))
      .orderBy(desc(fxRates.date))
      .limit(1);
    return row
      ? {
          day: row.date as Day,
          usdEur: row.usdEur,
          source: row.source as FxRate["source"],
        }
      : null;
  },

  async publishedFxAt(day) {
    const [row] = await db
      .select()
      .from(fxRates)
      .where(and(lte(fxRates.date, day), eq(fxRates.source, "published")))
      .orderBy(desc(fxRates.date))
      .limit(1);
    return row ? { day: row.date as Day, usdEur: row.usdEur, source: "published" } : null;
  },

  async listSubscriptions() {
    const rows = await db.select().from(subscriptions).orderBy(subscriptions.name);
    return rows.map(toSubscription);
  },

  async getSubscription(id) {
    const [row] = await db.select().from(subscriptions).where(eq(subscriptions.id, id));
    return row ? toSubscription(row) : null;
  },

  async unitPrices(id) {
    const rows = await db
      .select()
      .from(subscriptionUnitPrices)
      .where(eq(subscriptionUnitPrices.subscriptionId, id));
    return rows.map(toUnitPrice);
  },

  async allUnitPrices() {
    return (await db.select().from(subscriptionUnitPrices)).map(toUnitPrice);
  },

  async saveUnitPrice(price) {
    await db
      .insert(subscriptionUnitPrices)
      .values({
        subscriptionId: price.subscriptionId,
        unitPriceUsd: price.unitPriceUsd,
        validFrom: price.validFrom,
      })
      .onConflictDoUpdate({
        target: [subscriptionUnitPrices.subscriptionId, subscriptionUnitPrices.validFrom],
        set: { unitPriceUsd: price.unitPriceUsd },
      });
  },

  async getModel(id) {
    const [row] = await db.select().from(models).where(eq(models.id, id));
    return row ? toModel(row) : null;
  },

  async getModels(ids) {
    if (ids.length === 0) return [];
    return (
      await db
        .select()
        .from(models)
        .where(inArray(models.id, [...ids]))
    ).map(toModel);
  },

  async insertModel(model) {
    await db.insert(models).values(model).onConflictDoNothing({ target: models.id });
  },

  async findAlias(raw, toolKind) {
    const rows = await db
      .select()
      .from(modelAliases)
      .where(
        and(
          eq(modelAliases.raw, raw),
          or(eq(modelAliases.toolKind, toolKind), isNull(modelAliases.toolKind)),
        ),
      );
    const own = rows.find((r) => r.toolKind === toolKind) ?? rows[0];
    return own ? toAlias(own) : null;
  },

  async getAlias(id) {
    const [row] = await db.select().from(modelAliases).where(eq(modelAliases.id, id));
    return row ? toAlias(row) : null;
  },

  async insertAlias(alias) {
    const [row] = await db.insert(modelAliases).values(alias).onConflictDoNothing().returning();
    if (row) return toAlias(row);
    const [existing] = await db
      .select()
      .from(modelAliases)
      .where(
        and(
          eq(modelAliases.raw, alias.raw),
          alias.toolKind === null
            ? isNull(modelAliases.toolKind)
            : eq(modelAliases.toolKind, alias.toolKind),
        ),
      );
    if (!existing) throw new Error(`alias ${alias.raw}: conflicto sin fila`);
    return toAlias(existing);
  },

  async updateAlias(alias) {
    await db
      .update(modelAliases)
      .set({ modelId: alias.modelId, status: alias.status, updatedAt: sql`now()` })
      .where(eq(modelAliases.id, alias.id));
  },

  async listAliases(status) {
    const rows = await db
      .select()
      .from(modelAliases)
      .where(status ? eq(modelAliases.status, status) : undefined)
      .orderBy(modelAliases.raw);
    return rows.map(toAlias);
  },

  async fingerprint() {
    // Solo lo que cambia un importe ya calculado. Los alias `auto` y `pending` y los modelos nuevos
    // no: los crea la propia valoración para usos nuevos o pendientes, que ya se valoran sin esto.
    // De los modelos decididos cuenta también su proveedor de tarifa API, que puede corregir una
    // migración (D139).
    // Los precios de todos los proveedores: cualquier cambio de models.dev revalora (una vez al día).
    const result = await db.execute<{ hash: string }>(sql`
      SELECT md5(concat_ws('|',
        (SELECT string_agg(concat_ws(',', a.raw, a.tool_kind, a.model_id, a.status,
                                     m.api_price_provider), ';'
           ORDER BY a.raw, a.tool_kind NULLS FIRST)
           FROM pricing.model_aliases a LEFT JOIN pricing.models m ON m.id = a.model_id
           WHERE a.status IN ('confirmed', 'unpriced')),
        (SELECT string_agg(concat_ws(',', code, unit, fallback_price_provider,
                                     paid_by_company), ';'
           ORDER BY code) FROM pricing.subscriptions),
        (SELECT string_agg(concat_ws(',', subscription_id, unit_price_usd, valid_from), ';'
           ORDER BY subscription_id, valid_from) FROM pricing.subscription_unit_prices),
        (SELECT concat_ws(',', count(*), max(valid_from),
                          md5(string_agg(source_hash || valid_from, ',' ORDER BY id)))
           FROM pricing.price_versions)
      )) AS hash`);
    const hash = result.rows[0]?.hash;
    if (!hash) throw new Error("pricing.fingerprint: sin resultado");
    return hash;
  },

  async countAliases(status) {
    const [row] = await db
      .select({ n: count() })
      .from(modelAliases)
      .where(eq(modelAliases.status, status));
    return row?.n ?? 0;
  },
});
