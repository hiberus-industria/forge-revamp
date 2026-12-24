import type { AsyncResult, Day, Period } from "../../../shared/kernel/index.ts";
import type { FxRate, PublishedRate } from "../domain/fx.ts";
import type {
  AliasStatus,
  CatalogModel,
  Model,
  ModelAlias,
  ModelAliasId,
  ModelId,
} from "../domain/model.ts";
import type { CatalogPrice, PriceVersion } from "../domain/price.ts";
import type { Subscription, SubscriptionId, UnitPrice } from "../domain/subscription.ts";

/** Lo que publica hoy la fuente de precios (models.dev): modelos y precios por proveedor. */
export interface PriceCatalog {
  readonly models: readonly CatalogModel[];
  readonly prices: readonly CatalogPrice[];
  /** Entradas descartadas por no tener la forma esperada (04 § Principios, 4). */
  readonly skipped: number;
}

export type SourceError =
  | { readonly kind: "unavailable"; readonly reason: string }
  | { readonly kind: "invalid_format"; readonly reason: string };

/** Puerto de la fuente de precios (ACL `integrations/modelsdev`). */
export interface PriceCatalogSource {
  fetch(): AsyncResult<PriceCatalog, SourceError>;
}

/**
 * Puerto de la fuente de tipos de cambio (ACL `integrations/ecb`). `recent`: los últimos 90 días;
 * `history`: todo el histórico (la carga inicial y huecos de más de 90 días).
 */
export interface FxSource {
  fetch(range: "recent" | "history"): AsyncResult<readonly PublishedRate[], SourceError>;
}

/** Lo que pricing necesita saber del uso: desde cuándo hay consumos (carga inicial, 04). */
export interface UsageHistory {
  oldestOccurredAt(): Promise<Date | null>;
}

/**
 * Usos sin valorar por alias (módulo valuation): el efecto de cada modelo por decidir en Catálogo
 * («41 usos sin valorar.»).
 */
export interface UnvaluedUses {
  countByAlias(): Promise<ReadonlyMap<string, number>>;
}

/** Quién usa una cadena de modelo (módulo valuation). */
export interface AliasUses {
  /** La suscripción con más usos de este alias (D139); `null` si no lo usa ningún canal de pago. */
  mainSubscription(alias: Pick<ModelAlias, "raw" | "toolKind">): Promise<SubscriptionId | null>;
}

/** Meses cerrados (módulo periods). */
export interface ClosedPeriods {
  isClosed(period: Period): Promise<boolean>;
}

export interface PricingRepository {
  // Catálogo de la fuente
  /** Inserta o actualiza los modelos vistos hoy (`lastSeenOn = day`); los que faltan se conservan (D137). */
  upsertCatalog(models: readonly CatalogModel[], day: Day): Promise<void>;
  /** Entradas cuya clave normalizada es `matchKey`. */
  catalogByMatchKey(matchKey: string): Promise<CatalogModel[]>;
  /** Entradas cuyo modelo canónico es `id`. */
  catalogByModel(id: ModelId): Promise<CatalogModel[]>;
  /** Modelos canónicos que contienen `query` (para elegir uno en Catálogo), con su nombre. */
  searchCatalog(query: string, limit: number): Promise<{ id: ModelId; name: string }[]>;
  /** Proveedores vistos en la última sincronización. */
  providersSeenOn(day: Day): Promise<Set<string>>;

  // Precios
  /** Huella de la última versión de cada `(proveedor, clave)` (`priceKey`). */
  latestPriceFingerprints(): Promise<Map<string, string>>;
  insertPriceVersions(prices: readonly CatalogPrice[], validFrom: Day): Promise<number>;
  hasPriceVersions(): Promise<boolean>;
  /** Versiones de un modelo canónico en un proveedor (cualquiera de sus claves en ese proveedor). */
  priceVersions(provider: string, modelId: ModelId): Promise<PriceVersion[]>;

  // Tipos de cambio
  fxDays(from: Day, to: Day): Promise<Set<Day>>;
  /** Escribe los días; uno `carried` se sustituye por el publicado, uno `published` no cambia. */
  upsertFxRates(rates: readonly FxRate[]): Promise<number>;
  /** El tipo del día o, si falta, el último anterior. */
  fxRateAt(day: Day): Promise<FxRate | null>;
  /** El último tipo publicado (no arrastrado) en o antes del día. */
  publishedFxAt(day: Day): Promise<FxRate | null>;

  // Suscripciones
  listSubscriptions(): Promise<Subscription[]>;
  getSubscription(id: SubscriptionId): Promise<Subscription | null>;
  unitPrices(id: SubscriptionId): Promise<UnitPrice[]>;
  allUnitPrices(): Promise<UnitPrice[]>;
  saveUnitPrice(price: UnitPrice): Promise<void>;

  // Modelos y alias
  getModel(id: ModelId): Promise<Model | null>;
  getModels(ids: readonly ModelId[]): Promise<Model[]>;
  insertModel(model: Model): Promise<void>;
  /** El alias de la herramienta, o el general (`toolKind` nulo) si no hay uno propio. */
  findAlias(raw: string, toolKind: string): Promise<ModelAlias | null>;
  getAlias(id: ModelAliasId): Promise<ModelAlias | null>;
  /** Inserta el alias; si otro proceso lo creó antes, devuelve ese. */
  insertAlias(alias: ModelAlias): Promise<ModelAlias>;
  updateAlias(alias: ModelAlias): Promise<void>;
  listAliases(status: AliasStatus | null): Promise<ModelAlias[]>;
  countAliases(status: AliasStatus): Promise<number>;

  /** Huella de lo que cambia un importe ya calculado (`ReferenceData.fingerprint`). */
  fingerprint(): Promise<string>;
}
