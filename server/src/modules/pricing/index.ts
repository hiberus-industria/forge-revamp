// API pública del módulo pricing: lo único que pueden importar otros módulos, integraciones y main/.
import type { AuditRecorder } from "../../shared/audit/index.ts";
import type { Database } from "../../shared/db/client.ts";
import type { Clock } from "../../shared/kernel/index.ts";
import type { SweepRecorder } from "../../shared/sweeps/index.ts";
import { modelAliasRoutes, modelRoutes, subscriptionRoutes } from "./adapters/in/http.ts";
import { postgresPricingRepository } from "./adapters/out/postgres-pricing-repository.ts";
import {
  decide,
  listAliases,
  type ResolveModel,
  resolveModel,
  searchModels,
} from "./application/models.ts";
import type {
  AliasUses,
  ClosedPeriods,
  FxSource,
  PriceCatalogSource,
  UnvaluedUses,
  UsageHistory,
} from "./application/ports.ts";
import { type ReferenceData, referenceData } from "./application/reference.ts";
import { type RunSnapshot, runSnapshot } from "./application/snapshot.ts";
import { listSubscriptions, setUnitPrice } from "./application/subscriptions.ts";

export type { ResolveModel, ResolveModelInput } from "./application/models.ts";
export type {
  AliasUses,
  ClosedPeriods,
  FxSource,
  PriceCatalog,
  PriceCatalogSource,
  SourceError,
  UnvaluedUses,
  UsageHistory,
} from "./application/ports.ts";
export type { ReferenceData } from "./application/reference.ts";
export {
  type RunSnapshot,
  SNAPSHOT_JOB,
  type SnapshotError,
  type SnapshotResult,
} from "./application/snapshot.ts";
export type { FxRate, PublishedRate } from "./domain/fx.ts";
export type { AliasStatus, CatalogModel, Model, ModelAlias, ModelId } from "./domain/model.ts";
export type { CatalogPrice, PriceComponents, PriceVersion } from "./domain/price.ts";
export type { Subscription, SubscriptionId, UnitPrice } from "./domain/subscription.ts";

export interface PricingModule {
  readonly reference: ReferenceData;
  readonly resolveModel: ResolveModel;
  /** Alias de modelo por decidir: el contador de Catálogo (D95). */
  pendingAliases(): Promise<number>;
  /** Job `pricing.snapshot`; solo lo ejecuta el worker. */
  readonly snapshot: RunSnapshot;
  /** Rutas de manager: `/v1/model-aliases`, `/v1/models` y `/v1/subscriptions`. */
  readonly routes: {
    readonly modelAliases: ReturnType<typeof modelAliasRoutes>;
    readonly models: ReturnType<typeof modelRoutes>;
    readonly subscriptions: ReturnType<typeof subscriptionRoutes>;
  };
}

export const createPricingModule = (deps: {
  db: Database;
  audit: AuditRecorder;
  clock: Clock;
  sweeps: SweepRecorder;
  catalog: PriceCatalogSource;
  fx: FxSource;
  usage: UsageHistory;
  closedPeriods: ClosedPeriods;
  unvalued: UnvaluedUses;
  aliasUses: AliasUses;
}): PricingModule => {
  const repository = postgresPricingRepository(deps.db);
  const app = { repository, audit: deps.audit, unvalued: deps.unvalued, aliasUses: deps.aliasUses };
  const subscriptions = { ...app, closedPeriods: deps.closedPeriods, clock: deps.clock };
  return {
    reference: referenceData(repository),
    resolveModel: resolveModel(app),
    pendingAliases: () => repository.countAliases("pending"),
    snapshot: runSnapshot({
      repository,
      catalog: deps.catalog,
      fx: deps.fx,
      usage: deps.usage,
      sweeps: deps.sweeps,
      clock: deps.clock,
    }),
    routes: {
      modelAliases: modelAliasRoutes({ list: listAliases(app), decide: decide(app) }),
      models: modelRoutes(searchModels(app)),
      subscriptions: subscriptionRoutes({
        list: listSubscriptions(subscriptions),
        setUnitPrice: setUnitPrice(subscriptions),
      }),
    },
  };
};
