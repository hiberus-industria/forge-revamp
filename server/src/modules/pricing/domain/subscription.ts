import {
  type Day,
  err,
  type Id,
  ok,
  type Period,
  type Result,
} from "../../../shared/kernel/index.ts";
import { versionAt } from "./dated.ts";

export type SubscriptionId = Id<"Subscription">;
export type SubscriptionUnit = "credits" | "usd";

/** Vía por la que se paga el uso de modelos (D81): importan su unidad y si la paga Hiberus. */
export interface Subscription {
  readonly id: SubscriptionId;
  readonly code: string;
  readonly name: string;
  readonly unit: SubscriptionUnit;
  /** Proveedor de precios con el que se valora si no hay coste reportado (06 § Datos de referencia). */
  readonly fallbackPriceProvider: string | null;
  /** Falso: la paga cada persona y su uso cuesta 0 €, con su tarifa API (D213). */
  readonly paidByCompany: boolean;
}

/** Precio por crédito de una suscripción `credits`, desde un día (D81). */
export interface UnitPrice {
  readonly subscriptionId: SubscriptionId;
  /** USD por unidad, decimal con punto y hasta 6 decimales (`numeric(12,6)`). */
  readonly unitPriceUsd: string;
  readonly validFrom: Day;
}

/** Precio por crédito vigente un día; `null` antes del primero (no hay precio que inventar). */
export const unitPriceAt = (prices: readonly UnitPrice[], day: Day): UnitPrice | null =>
  versionAt(prices, day);

export type UnitPriceError =
  | { readonly kind: "not_credits" }
  | { readonly kind: "invalid_price" }
  | { readonly kind: "period_closed"; readonly period: Period };

const PRICE = /^\d{1,6}(?:\.\d{1,6})?$/;

export interface UnitPriceChange {
  readonly price: UnitPrice;
  /** El precio que sustituye, si ya había uno con la misma `validFrom` (se audita). */
  readonly replaces: UnitPrice | null;
}

/**
 * Nuevo precio por crédito desde un día (09 § Suscripciones). Solo en suscripciones `credits`, con
 * un precio positivo y una fecha que no cae en un mes cerrado. La misma `validFrom` sustituye el valor.
 */
export const changeUnitPrice = (
  subscription: Subscription,
  existing: readonly UnitPrice[],
  input: { unitPriceUsd: string; validFrom: Day },
  closedPeriod: Period | null,
): Result<UnitPriceChange, UnitPriceError> => {
  if (subscription.unit !== "credits") return err({ kind: "not_credits" });
  if (!PRICE.test(input.unitPriceUsd) || !/[1-9]/.test(input.unitPriceUsd)) {
    return err({ kind: "invalid_price" });
  }
  if (closedPeriod !== null) return err({ kind: "period_closed", period: closedPeriod });
  return ok({
    price: { subscriptionId: subscription.id, ...input },
    replaces: existing.find((p) => p.validFrom === input.validFrom) ?? null,
  });
};
