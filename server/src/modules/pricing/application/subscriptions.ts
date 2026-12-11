import type { AuditRecorder } from "../../../shared/audit/index.ts";
import {
  type AsyncResult,
  type Clock,
  type Day,
  dayOf,
  err,
  type Id,
  ok,
  type Period,
} from "../../../shared/kernel/index.ts";
import {
  changeUnitPrice,
  type Subscription,
  type SubscriptionId,
  type UnitPrice,
  type UnitPriceError,
  unitPriceAt,
} from "../domain/subscription.ts";
import type { ClosedPeriods, PricingRepository } from "./ports.ts";

interface Deps {
  readonly repository: PricingRepository;
  readonly closedPeriods: ClosedPeriods;
  readonly audit: AuditRecorder;
  readonly clock: Clock;
}

export interface SubscriptionView {
  readonly subscription: Subscription;
  /** De la más reciente a la más antigua (solo `credits`). */
  readonly unitPrices: readonly UnitPrice[];
  /** El precio por crédito de hoy. */
  readonly currentUnitPrice: UnitPrice | null;
}

export type ListSubscriptions = () => Promise<SubscriptionView[]>;

export const listSubscriptions =
  ({ repository, clock }: Deps): ListSubscriptions =>
  async () => {
    const today = dayOf(clock.now());
    const prices = await repository.allUnitPrices();
    return (await repository.listSubscriptions()).map((subscription) => {
      const own = prices
        .filter((p) => p.subscriptionId === subscription.id)
        .sort((a, b) => (a.validFrom < b.validFrom ? 1 : -1));
      return { subscription, unitPrices: own, currentUnitPrice: unitPriceAt(own, today) };
    });
  };

export type SetUnitPriceError = { readonly kind: "not_found" } | UnitPriceError;

export type SetUnitPrice = (
  id: SubscriptionId,
  input: { unitPriceUsd: string; validFrom: Day },
  actor: Id<"Person">,
) => AsyncResult<SubscriptionView, SetUnitPriceError>;

/**
 * Precio por crédito desde una fecha (09 § Suscripciones, D81): versión nueva, o sustitución
 * auditada si ya hay una con esa fecha. La revaloración de los meses abiertos llega con P2.2.
 */
export const setUnitPrice =
  (deps: Deps): SetUnitPrice =>
  async (id, input, actor) => {
    const subscription = await deps.repository.getSubscription(id);
    if (!subscription) return err({ kind: "not_found" });
    const period = input.validFrom.slice(0, 7) as Period;
    const change = changeUnitPrice(
      subscription,
      await deps.repository.unitPrices(id),
      input,
      (await deps.closedPeriods.isClosed(period)) ? period : null,
    );
    if (!change.ok) return change;
    await deps.repository.saveUnitPrice(change.value.price);
    await deps.audit.record({
      actorPersonId: actor,
      action: change.value.replaces ? "pricing.replaceUnitPrice" : "pricing.addUnitPrice",
      entityType: "subscription",
      entityId: id,
      payload: {
        validFrom: input.validFrom,
        unitPriceUsd: input.unitPriceUsd,
        ...(change.value.replaces
          ? { previousUnitPriceUsd: change.value.replaces.unitPriceUsd }
          : {}),
      },
    });
    const view = (await listSubscriptions(deps)()).find((v) => v.subscription.id === id);
    if (!view) return err({ kind: "not_found" });
    return ok(view);
  };
