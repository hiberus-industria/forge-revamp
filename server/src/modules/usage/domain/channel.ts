import type { Id } from "../../../shared/kernel/index.ts";

export type SubscriptionId = Id<"Subscription">;

/** Comodín de proveedor: cualquier proveedor de la herramienta (D58). */
export const ANY_PROVIDER = "*";

/** Canal que registra Forge: herramienta + proveedor (o comodín) → suscripción (D58, D117). */
export interface ChannelMapping {
  readonly toolKind: string;
  readonly providerRaw: string;
  readonly subscriptionId: SubscriptionId;
}

/** Suscripción de un consumo: la entrada exacta gana al comodín; sin entrada, ninguna. */
export const subscriptionFor = (
  mappings: readonly ChannelMapping[],
  toolKind: string,
  providerRaw: string,
): SubscriptionId | null => {
  const ofTool = mappings.filter((m) => m.toolKind === toolKind);
  const exact = ofTool.find((m) => m.providerRaw === providerRaw);
  return (exact ?? ofTool.find((m) => m.providerRaw === ANY_PROVIDER))?.subscriptionId ?? null;
};
