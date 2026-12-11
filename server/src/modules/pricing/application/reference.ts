import type { Day } from "../../../shared/kernel/index.ts";
import type { FxRate } from "../domain/fx.ts";
import type { ModelId } from "../domain/model.ts";
import { type PriceVersion, priceAt } from "../domain/price.ts";
import { type SubscriptionId, type UnitPrice, unitPriceAt } from "../domain/subscription.ts";
import type { PricingRepository } from "./ports.ts";

/**
 * Consultas de los datos de referencia fechados que usa la valoración (P2.2): el precio de un
 * modelo en un proveedor, el precio por crédito de una suscripción y el tipo de cambio, en un día.
 */
export interface ReferenceData {
  priceAt(modelId: ModelId, provider: string, day: Day): Promise<PriceVersion | null>;
  unitPriceAt(subscriptionId: SubscriptionId, day: Day): Promise<UnitPrice | null>;
  fxRateAt(day: Day): Promise<FxRate | null>;
}

export const referenceData = (repository: PricingRepository): ReferenceData => ({
  async priceAt(modelId, provider, day) {
    return priceAt(await repository.priceVersions(provider, modelId), day);
  },
  async unitPriceAt(subscriptionId, day) {
    return unitPriceAt(await repository.unitPrices(subscriptionId), day);
  },
  fxRateAt: (day) => repository.fxRateAt(day),
});
