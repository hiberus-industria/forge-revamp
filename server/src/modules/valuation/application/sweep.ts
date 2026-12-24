import { createHash } from "node:crypto";
import {
  type Clock,
  type Day,
  dayOf,
  nextPeriod,
  type Period,
  periodOf,
} from "../../../shared/kernel/index.ts";
import type { SweepRecorder } from "../../../shared/sweeps/index.ts";
import type { ModelId, ReferenceData, ResolveModel, SubscriptionId } from "../../pricing/index.ts";
import type { UsageHistory, UsageRecord } from "../../usage/index.ts";
import type { Price } from "../domain/tokens-cost.ts";
import {
  type ModelState,
  type Pending,
  sameValuation,
  type UsageToValue,
  type ValuationContext,
  valueEvent,
} from "../domain/valuation.ts";
import type { UsageEventId, ValuationRepository, ValuationWrite } from "./ports.ts";

export const VALUE_JOB = "valuation.value";

/** Usos por lote: cada lote se guarda (con el cursor) en una transacción. */
const PAGE = 500;

export interface ValuationDeps {
  readonly repository: ValuationRepository;
  readonly usage: Pick<
    UsageHistory,
    | "changedAfter"
    | "byIds"
    | "inPeriod"
    | "oldestOccurredAt"
    | "subscriptionFor"
    | "channelsFingerprint"
  >;
  readonly pricing: { readonly reference: ReferenceData; readonly resolveModel: ResolveModel };
  readonly periods: { closedPeriods(): Promise<ReadonlySet<Period>> };
  readonly sweeps: SweepRecorder;
  readonly clock: Clock;
}

export interface ValuationRunResult {
  /** Usos nuevos o con medidas sustituidas leídos de la lista de cambios. */
  readonly changed: number;
  /** Pendientes que se volvieron a intentar. */
  readonly retried: number;
  /** Usos de meses abiertos revisados porque cambió la huella de pricing o de los canales (D117). */
  readonly revalued: number;
  /** Valoraciones escritas (nuevas o que cambiaron). */
  readonly written: number;
  /** Usos que quedan sin valorar, por motivo (D144). */
  readonly pending: Readonly<Record<string, number>>;
}

/**
 * Datos de referencia de un uso, con memoria durante una pasada: miles de usos comparten
 * suscripción, alias, precio y tipo de cambio del mismo día.
 */
const contextLoader = (deps: ValuationDeps) => {
  const memo = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, load: () => Promise<T>): Promise<T> => {
    let hit = memo.get(key) as Promise<T> | undefined;
    if (!hit) {
      hit = load();
      memo.set(key, hit);
    }
    return hit;
  };
  const { reference, resolveModel } = deps.pricing;

  const modelState = async (
    u: UsageRecord,
    subscriptionId: SubscriptionId,
  ): Promise<ModelState> => {
    const alias = await once(`alias|${u.toolKind}|${u.modelRaw}|${subscriptionId}`, () =>
      resolveModel({ raw: u.modelRaw, toolKind: u.toolKind, subscriptionId }),
    );
    if (alias.status === "unpriced") return { kind: "unpriced" };
    if (alias.status === "pending" || !alias.modelId) return { kind: "pending", aliasId: alias.id };
    const id = alias.modelId;
    const model = await once(`model|${id}`, () => reference.model(id));
    // Un alias decidido siempre apunta a un modelo creado (FK); si no, que espere como por decidir.
    if (!model) return { kind: "pending", aliasId: alias.id };
    return {
      kind: "resolved",
      id: model.id,
      apiPriceProvider: model.apiPriceProvider,
      fastModeMultiplier: model.fastModeMultiplier,
    };
  };

  const priceIn = async (modelId: string, provider: string, day: Day): Promise<Price | null> => {
    const v = await once(`price|${modelId}|${provider}|${day}`, () =>
      reference.priceAt(modelId as ModelId, provider, day),
    );
    return v ? { id: v.id, ...v.components } : null;
  };

  return async (u: UsageRecord): Promise<{ usage: UsageToValue; ctx: ValuationContext }> => {
    const day = dayOf(u.occurredAt);
    const usage: UsageToValue = {
      day,
      tokens: u.tokens,
      reportedCostUsd: u.reportedCostUsd,
      reportedCredits: u.reportedCredits,
      speed: u.speed,
    };
    const fx = await once(`fx|${day}`, () => reference.publishedFxAt(day));
    const ctxFx = fx ? { day: fx.day, usdEur: fx.usdEur } : null;
    const subscriptionId = await once(`channel|${u.toolKind}|${u.providerRaw}`, () =>
      deps.usage.subscriptionFor(u.toolKind, u.providerRaw),
    );
    const subscription = subscriptionId
      ? await once(`subscription|${subscriptionId}`, () => reference.subscription(subscriptionId))
      : null;
    if (!subscription) {
      // Sin canal no se crea alias: el uso espera a que vuelva a haber suscripción (D144).
      return {
        usage,
        ctx: {
          subscription: null,
          model: { kind: "unpriced" },
          prices: new Map(),
          unitPriceUsd: null,
          fx: ctxFx,
        },
      };
    }
    const sid = subscription.id;
    const model = await modelState(u, sid);
    const prices = new Map<string, Price>();
    if (model.kind === "resolved") {
      for (const provider of new Set([
        subscription.fallbackPriceProvider,
        model.apiPriceProvider,
      ])) {
        if (provider === null) continue;
        const price = await priceIn(model.id, provider, day);
        if (price) prices.set(provider, price);
      }
    }
    const unitPrice =
      subscription.unit === "credits"
        ? await once(`unit|${sid}|${day}`, () => reference.unitPriceAt(sid, day))
        : null;
    return {
      usage,
      ctx: {
        subscription: {
          id: sid,
          unit: subscription.unit,
          fallbackPriceProvider: subscription.fallbackPriceProvider,
          paidByCompany: subscription.paidByCompany,
        },
        model,
        prices,
        unitPriceUsd: unitPrice?.unitPriceUsd ?? null,
        fx: ctxFx,
      },
    };
  };
};

const samePending = (a: Pending | undefined, b: Pending): boolean =>
  a !== undefined && a.reason === b.reason && a.aliasId === b.aliasId;

/** Meses de `from` a `to`, ambos incluidos. */
const periodsBetween = (from: Period, to: Period): Period[] => {
  const out: Period[] = [];
  for (let p = from; p <= to; p = nextPeriod(p)) out.push(p);
  return out;
};

/**
 * Barrido `valuation.value` (D102, D117, D143): valora todo uso sin valoración vigente y revalora
 * los meses abiertos cuando cambian los datos de referencia. Tres pasos, cada lote en su transacción:
 *
 * 1. **Cambios**: los usos nuevos o con medidas sustituidas (D56, en cualquier mes) desde el cursor.
 * 2. **Pendientes**: los que no se pudieron valorar, por si ya se puede (D144).
 * 3. **Revaloración**: si la huella de pricing o de los canales cambió desde la última pasada que
 *    terminó bien, todos los usos de los meses abiertos. Solo se escribe lo que cambia.
 *
 * Idempotente: repetirlo sin cambios no escribe nada.
 */
export const runValuation = (deps: ValuationDeps) => async (): Promise<ValuationRunResult> => {
  const { repository, usage, sweeps, clock } = deps;
  await sweeps.started(VALUE_JOB);
  const lastFingerprint = await sweeps.lastConfigHash(VALUE_JOB);
  const load = contextLoader(deps);
  let written = 0;

  /** Valora un lote y devuelve lo que hay que escribir. */
  const plan = async (records: readonly UsageRecord[]): Promise<Omit<ValuationWrite, "cursor">> => {
    const current = await repository.current(records.map((r) => r.id));
    const valued: ValuationWrite["valued"][number][] = [];
    const pending: ValuationWrite["pending"][number][] = [];
    const retried: UsageEventId[] = [];
    for (const record of records) {
      const { usage: toValue, ctx } = await load(record);
      const result = valueEvent(toValue, ctx);
      if (result.ok) {
        const before = current.valuations.get(record.id);
        if (!before || !sameValuation(before, result.value) || current.pending.has(record.id)) {
          valued.push({ id: record.id, valuation: result.value });
        }
      } else if (
        samePending(current.pending.get(record.id), result.error) &&
        !current.valuations.has(record.id)
      ) {
        retried.push(record.id);
      } else {
        pending.push({ id: record.id, pending: result.error });
      }
    }
    written += valued.length;
    return { valued, pending, retried };
  };

  // 1. Lista de cambios desde el cursor.
  let changed = 0;
  let cursor = await repository.cursor();
  for (;;) {
    const page = await usage.changedAfter(cursor, PAGE);
    if (page.items.length === 0 || !page.next) break;
    await repository.apply({ ...(await plan(page.items)), cursor: page.next }, clock.now());
    changed += page.items.length;
    cursor = page.next;
  }

  // 2. Pendientes.
  let retried = 0;
  let afterPending: UsageEventId | null = null;
  for (;;) {
    const ids = await repository.pendingIds(afterPending, PAGE);
    if (ids.length === 0) break;
    const records = await usage.byIds(ids);
    await repository.apply(await plan(records), clock.now());
    retried += ids.length;
    afterPending = ids.at(-1) ?? null;
  }

  // 3. Revaloración de los meses abiertos (D117). La huella se toma ahora, después de valorar lo
  // nuevo: si cambia durante la revaloración, la siguiente pasada la repite. La primera pasada
  // acaba de valorarlo todo con los datos de hoy.
  const fingerprint = createHash("sha256")
    .update(`${await deps.pricing.reference.fingerprint()}|${await usage.channelsFingerprint()}`)
    .digest("hex");
  let revalued = 0;
  if (lastFingerprint !== null && lastFingerprint !== fingerprint) {
    const oldest = await usage.oldestOccurredAt();
    const closed = await deps.periods.closedPeriods();
    const months = oldest ? periodsBetween(periodOf(oldest), periodOf(clock.now())) : [];
    for (const period of months.filter((p) => !closed.has(p))) {
      let afterId: UsageEventId | null = null;
      for (;;) {
        const records = await usage.inPeriod(period, afterId, PAGE);
        if (records.length === 0) break;
        // Si el mes se cerró mientras tanto, no se toca (invariante 7, D193).
        if (
          !(await repository.apply({ ...(await plan(records)), openPeriod: period }, clock.now()))
        ) {
          break;
        }
        revalued += records.length;
        afterId = records.at(-1)?.id ?? null;
      }
    }
  }

  const pendingCounts = Object.fromEntries(await repository.pendingByReason());
  await sweeps.succeeded(VALUE_JOB, {
    processed: changed + retried + revalued,
    configHash: fingerprint,
  });
  return { changed, retried, revalued, written, pending: pendingCounts };
};
