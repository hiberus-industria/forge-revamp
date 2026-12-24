import {
  type Day,
  DECIMAL_ZERO,
  type Decimal,
  divDecimal,
  err,
  formatDecimal,
  isPositive,
  mulDecimal,
  ok,
  parseDecimal,
  plainDecimal,
  type Result,
  roundDecimal,
} from "../../../shared/kernel/index.ts";
import { isPriced, type Price, type Tokens, tokensCost } from "./tokens-cost.ts";

/** Decimales de un importe guardado (`numeric(18,6)`, D142): se redondea por uso solo aquí. */
export const AMOUNT_SCALE = 6;
/** Decimales de unas unidades calculadas (créditos = USD / precio por crédito). */
export const UNITS_SCALE = 9;

/**
 * Por qué un uso no tiene valoración (D144): lista cerrada. La valoración los reintenta en cada
 * pasada; Salud los cuenta por motivo y Catálogo, los de cada modelo por decidir.
 */
export type PendingReason =
  /** El canal ya no está en `channel_mappings` (D96, D117). */
  | "no_subscription"
  /** El alias del modelo está por decidir (D139, D140). */
  | "model_pending"
  /** Ni el proveedor de respaldo ni el de la tarifa API publican precio > 0 para el modelo. */
  | "no_price"
  /** La suscripción de créditos no tiene precio por crédito en esa fecha (D81). */
  | "no_unit_price"
  /** No hay ningún tipo de cambio publicado en o antes del día del uso (D141). */
  | "no_fx";

/**
 * De dónde salen las unidades: `reported` (las da la herramienta), `calculated` (tokens × precio),
 * `estimated` (Kiro, fase posterior) o `unpriced` (modelo sin precio y sin coste reportado: 0 €,
 * «uso sin precio», D103).
 */
export type UnitsMethod = "reported" | "calculated" | "estimated" | "unpriced";

export type SubscriptionUnit = "credits" | "usd";

/** El uso tal y como se valora: lo observado, sin dinero (D117). */
export interface UsageToValue {
  readonly day: Day;
  readonly tokens: Tokens;
  readonly reportedCostUsd: string | null;
  readonly reportedCredits: string | null;
  readonly speed: "standard" | "fast";
}

/** El modelo del uso según su alias (D58, D103, D139). */
export type ModelState =
  | {
      readonly kind: "resolved";
      readonly id: string;
      readonly apiPriceProvider: string;
      readonly fastModeMultiplier: string;
    }
  | { readonly kind: "pending"; readonly aliasId: string }
  | { readonly kind: "unpriced" };

/** Los datos de referencia del día del uso, ya buscados (06 § Datos de referencia). */
export interface ValuationContext {
  readonly subscription: {
    readonly id: string;
    readonly unit: SubscriptionUnit;
    readonly fallbackPriceProvider: string | null;
    /** Falso: la paga cada persona y el uso cuesta 0 € (D213). */
    readonly paidByCompany: boolean;
  } | null;
  readonly model: ModelState;
  /** Precio vigente del modelo en cada proveedor que puede hacer falta (respaldo y tarifa API). */
  readonly prices: ReadonlyMap<string, Price>;
  readonly unitPriceUsd: string | null;
  /** El último tipo publicado en o antes del día (D141). */
  readonly fx: { readonly day: Day; readonly usdEur: string } | null;
}

/** Una valoración (07 § valuation): unidades, coste y tarifa API en USD, y con qué se calcularon. */
export interface Valuation {
  readonly subscriptionId: string;
  readonly modelId: string | null;
  readonly units: string;
  readonly unit: SubscriptionUnit;
  readonly costUsd: string;
  /** `null`: «n/d», sin tarifa API (modelo sin precio o sin modelo). */
  readonly apiCostUsd: string | null;
  readonly unitsMethod: UnitsMethod;
  readonly unitPriceUsd: string | null;
  readonly priceVersionId: string | null;
  readonly apiPriceVersionId: string | null;
  /** Día del tipo de cambio publicado que convierte a euros (siempre una fila `published`). */
  readonly fxRateDate: Day;
}

export interface Pending {
  readonly reason: PendingReason;
  /** El alias que falta decidir, solo con `model_pending`. */
  readonly aliasId: string | null;
}

const pending = (reason: PendingReason, aliasId: string | null = null) =>
  err<Pending>({ reason, aliasId });

const amount = (d: Decimal): string => formatDecimal(d, AMOUNT_SCALE);
const NO_COST = amount(DECIMAL_ZERO);
/** Unidades de una suscripción `usd`: los USD medidos, sin ceros sobrantes. */
const usdUnits = (d: Decimal): string => plainDecimal(roundDecimal(d, AMOUNT_SCALE));

type Resolved = Extract<ModelState, { kind: "resolved" }>;

/**
 * Coste por tokens con el primer proveedor que publique precio > 0 (06): el de respaldo de la
 * suscripción si lo hay y, si no, el de la tarifa API del modelo.
 */
const calculated = (
  usage: UsageToValue,
  model: Resolved,
  ctx: ValuationContext,
): { usd: Decimal; priceId: string } | null => {
  const providers = [ctx.subscription?.fallbackPriceProvider ?? null, model.apiPriceProvider];
  const fast = usage.speed === "fast" ? model.fastModeMultiplier : null;
  for (const provider of providers) {
    const price = provider === null ? undefined : ctx.prices.get(provider);
    if (!price || !isPriced(price)) continue;
    const usd = tokensCost(usage.tokens, price, fast);
    if (usd) return { usd, priceId: price.id };
  }
  return null;
};

/** Tarifa API (06): `tokensCost(model, api_price_provider, date)`; `null` sin modelo o sin precio. */
const apiCost = (
  usage: UsageToValue,
  ctx: ValuationContext,
): { usd: string; id: string } | null => {
  if (ctx.model.kind !== "resolved") return null;
  const price = ctx.prices.get(ctx.model.apiPriceProvider);
  if (!price || !isPriced(price)) return null;
  const fast = usage.speed === "fast" ? ctx.model.fastModeMultiplier : null;
  const usd = tokensCost(usage.tokens, price, fast);
  return usd ? { usd: amount(usd), id: price.id } : null;
};

/**
 * `valueEvent` (06 § Valoración por consumo, D81): unidades en la unidad de la suscripción, coste
 * en USD y tarifa API. Puro: el coste de un uso solo depende de él y de los datos de referencia de
 * su día, no de lo que se gaste en el resto del mes. Si falta algo, el motivo (D144).
 */
export const valueEvent = (
  usage: UsageToValue,
  ctx: ValuationContext,
): Result<Valuation, Pending> => {
  const { subscription, model } = ctx;
  if (!subscription) return pending("no_subscription");
  if (!ctx.fx) return pending("no_fx");
  // Un modelo por decidir deja el uso sin valorar aunque traiga su coste: así bloquea el cierre y
  // nadie ve un coste sin modelo (D140).
  if (model.kind === "pending") return pending("model_pending", model.aliasId);

  const api = apiCost(usage, ctx);
  /** Lo que le cuesta a Hiberus: nada si la suscripción la paga cada persona (D213). */
  const cost = (usd: Decimal): string => (subscription.paidByCompany ? amount(usd) : NO_COST);
  const base = {
    subscriptionId: subscription.id,
    modelId: model.kind === "resolved" ? model.id : null,
    unit: subscription.unit,
    apiCostUsd: api?.usd ?? null,
    apiPriceVersionId: api?.id ?? null,
    fxRateDate: ctx.fx.day,
  };
  const unpriced = (unitPriceUsd: string | null): Valuation => ({
    ...base,
    units: "0",
    costUsd: NO_COST,
    unitsMethod: "unpriced",
    unitPriceUsd,
    priceVersionId: null,
  });

  if (subscription.unit === "credits") {
    const unitPrice = ctx.unitPriceUsd === null ? null : parseDecimal(ctx.unitPriceUsd);
    if (!unitPrice || !isPositive(unitPrice)) return pending("no_unit_price");
    const unitPriceUsd = plainDecimal(unitPrice);
    const credits = usage.reportedCredits === null ? null : parseDecimal(usage.reportedCredits);
    if (credits) {
      // Créditos exactos de la herramienta (del nano AIU en Copilot): coste = créditos × precio.
      return ok({
        ...base,
        units: plainDecimal(credits),
        costUsd: cost(mulDecimal(credits, unitPrice)),
        unitsMethod: "reported",
        unitPriceUsd,
        priceVersionId: null,
      });
    }
    if (model.kind === "unpriced") return ok(unpriced(unitPriceUsd));
    const calc = calculated(usage, model, ctx);
    if (!calc) return pending("no_price");
    return ok({
      ...base,
      units: plainDecimal(divDecimal(calc.usd, unitPrice, UNITS_SCALE) as Decimal),
      costUsd: cost(calc.usd),
      unitsMethod: "calculated",
      unitPriceUsd,
      priceVersionId: calc.priceId,
    });
  }

  const reported = usage.reportedCostUsd === null ? null : parseDecimal(usage.reportedCostUsd);
  if (reported && isPositive(reported)) {
    return ok({
      ...base,
      units: usdUnits(reported),
      costUsd: cost(reported),
      unitsMethod: "reported",
      unitPriceUsd: null,
      priceVersionId: null,
    });
  }
  if (model.kind === "unpriced") return ok(unpriced(null));
  const calc = calculated(usage, model, ctx);
  if (!calc) return pending("no_price");
  return ok({
    ...base,
    units: usdUnits(calc.usd),
    costUsd: cost(calc.usd),
    unitsMethod: "calculated",
    unitPriceUsd: null,
    priceVersionId: calc.priceId,
  });
};

/** Dos valoraciones dan el mismo resultado (repetir el barrido no escribe nada). */
export const sameValuation = (a: Valuation, b: Valuation): boolean =>
  (Object.keys(a) as (keyof Valuation)[]).every((k) => a[k] === b[k]);
