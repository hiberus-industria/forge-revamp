import type { Day } from "../../../shared/kernel/index.ts";
import type { FxRate } from "../domain/fx.ts";
import type { Model, ModelId } from "../domain/model.ts";
import { type PriceVersion, priceAt } from "../domain/price.ts";
import {
  type Subscription,
  type SubscriptionId,
  type UnitPrice,
  unitPriceAt,
} from "../domain/subscription.ts";
import type { PricingRepository } from "./ports.ts";

/**
 * Consultas de los datos de referencia fechados que usa la valoración (P2.2): el precio de un
 * modelo en un proveedor, el precio por crédito de una suscripción y el tipo de cambio, en un día.
 */
export interface ReferenceData {
  priceAt(modelId: ModelId, provider: string, day: Day): Promise<PriceVersion | null>;
  unitPriceAt(subscriptionId: SubscriptionId, day: Day): Promise<UnitPrice | null>;
  fxRateAt(day: Day): Promise<FxRate | null>;
  /**
   * El último tipo **publicado** en o antes de `day` (D141): el de ese día si el BCE ya lo publicó;
   * si no (fin de semana, festivo u hoy antes de las 16:00), el anterior. Nunca uno arrastrado, que
   * puede cambiar: así el euro de una valoración no se mueve solo.
   */
  publishedFxAt(day: Day): Promise<FxRate | null>;
  model(id: ModelId): Promise<Model | null>;
  subscription(id: SubscriptionId): Promise<Subscription | null>;
  /**
   * Huella de lo de pricing que cambia un importe ya calculado: alias decididos por un manager,
   * suscripciones, precios por crédito y versiones de precio. Si cambia, la valoración revalora los
   * meses abiertos (D117, D143).
   */
  fingerprint(): Promise<string>;
}

export const referenceData = (repository: PricingRepository): ReferenceData => ({
  async priceAt(modelId, provider, day) {
    return priceAt(await repository.priceVersions(provider, modelId), day);
  },
  async unitPriceAt(subscriptionId, day) {
    return unitPriceAt(await repository.unitPrices(subscriptionId), day);
  },
  fxRateAt: (day) => repository.fxRateAt(day),
  publishedFxAt: (day) => repository.publishedFxAt(day),
  model: (id) => repository.getModel(id),
  subscription: (id) => repository.getSubscription(id),
  fingerprint: () => repository.fingerprint(),
});
