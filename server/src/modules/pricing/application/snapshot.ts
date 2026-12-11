import {
  type AsyncResult,
  addDays,
  type Clock,
  type Day,
  dayOf,
  err,
  maxDay,
  minDay,
  ok,
} from "../../../shared/kernel/index.ts";
import type { SweepRecorder } from "../../../shared/sweeps/index.ts";
import { fillFxDays, fxFetchFrom, missingFxDays } from "../domain/fx.ts";
import { newPriceVersions } from "../domain/price.ts";
import type {
  FxSource,
  PriceCatalogSource,
  PricingRepository,
  SourceError,
  UsageHistory,
} from "./ports.ts";

export const SNAPSHOT_JOB = "pricing.snapshot";

/** Días que cubre `eurofxref-hist-90d.xml` con margen: un hueco más antiguo pide el histórico. */
const RECENT_FX_DAYS = 80;

export interface SnapshotResult {
  readonly catalogModels: number;
  readonly priceVersions: number;
  /** `true` en la carga inicial: los precios valen desde el consumo más antiguo (04). */
  readonly initialLoad: boolean;
  readonly fxDaysWritten: number;
  /** Días sin tipo de cambio entre el consumo más antiguo y hoy, después de escribir. */
  readonly fxDaysMissing: number;
  /** Proveedores de respaldo de las suscripciones que la fuente ya no publica (D137). */
  readonly missingProviders: readonly string[];
  readonly skippedEntries: number;
}

export type SnapshotError = SourceError & { readonly source: "models.dev" | "ecb" };

export type RunSnapshot = () => AsyncResult<SnapshotResult, SnapshotError>;

interface Deps {
  readonly repository: PricingRepository;
  readonly catalog: PriceCatalogSource;
  readonly fx: FxSource;
  readonly usage: UsageHistory;
  readonly sweeps: SweepRecorder;
  readonly clock: Clock;
}

const syncPrices = async (deps: Deps, today: Day, start: Day) => {
  const catalog = await deps.catalog.fetch();
  if (!catalog.ok) return catalog;
  const { models, prices, skipped } = catalog.value;
  await deps.repository.upsertCatalog(models, today);
  // Carga inicial: los primeros precios valen desde el consumo más antiguo; después, desde el día
  // de la sincronización que ve el cambio (D137).
  const initialLoad = !(await deps.repository.hasPriceVersions());
  const changed = newPriceVersions(await deps.repository.latestPriceFingerprints(), prices);
  const inserted = await deps.repository.insertPriceVersions(changed, initialLoad ? start : today);
  const seen = await deps.repository.providersSeenOn(today);
  const missingProviders = (await deps.repository.listSubscriptions())
    .map((s) => s.fallbackPriceProvider)
    .filter((p): p is string => p !== null && !seen.has(p));
  return ok({
    catalogModels: models.length,
    priceVersions: inserted,
    initialLoad,
    missingProviders,
    skippedEntries: skipped,
  });
};

const syncFx = async (deps: Deps, today: Day, start: Day) => {
  const have = await deps.repository.fxDays(start, today);
  const [firstMissing] = missingFxDays(have, start, today);
  const recentFrom = addDays(today, -RECENT_FX_DAYS);
  const range = firstMissing !== undefined && firstMissing < recentFrom ? "history" : "recent";
  const published = await deps.fx.fetch(range);
  if (!published.ok) return published;
  // Histórico: desde el primer hueco. 90 días: toda su ventana (desde el consumo más antiguo, si es
  // posterior), para reescribir también los días arrastrados que el BCE ya publicó (D137).
  const from =
    range === "history" && firstMissing !== undefined ? firstMissing : maxDay(recentFrom, start);
  const rates = fillFxDays(
    published.value.filter((r) => r.day >= fxFetchFrom(from)),
    from,
    today,
  );
  const written = await deps.repository.upsertFxRates(rates);
  const after = await deps.repository.fxDays(start, today);
  return ok({ written, missing: missingFxDays(after, start, today).length });
};

const fail = async (deps: Deps, error: SnapshotError) => {
  await deps.sweeps.failed(SNAPSHOT_JOB, `${error.source}: ${error.reason}`);
  return err(error);
};

/**
 * Job diario `pricing.snapshot` (06 § Datos de referencia): guarda el catálogo y las versiones de
 * precio nuevas de models.dev y completa los tipos de cambio del BCE desde el consumo más antiguo.
 * Hace las dos partes aunque una falle; si alguna falla, devuelve el error para que pg-boss reintente
 * (D138). Repetirlo el mismo día no duplica nada.
 */
export const runSnapshot =
  (deps: Deps): RunSnapshot =>
  async () => {
    await deps.sweeps.started(SNAPSHOT_JOB);
    const today = dayOf(deps.clock.now());
    const oldest = await deps.usage.oldestOccurredAt();
    const start = oldest ? minDay(dayOf(oldest), today) : today;

    const prices = await syncPrices(deps, today, start);
    const fx = await syncFx(deps, today, start);
    if (!prices.ok) return fail(deps, { ...prices.error, source: "models.dev" });
    if (!fx.ok) return fail(deps, { ...fx.error, source: "ecb" });
    const result: SnapshotResult = {
      ...prices.value,
      fxDaysWritten: fx.value.written,
      fxDaysMissing: fx.value.missing,
    };
    await deps.sweeps.succeeded(SNAPSHOT_JOB, {
      processed: result.priceVersions + result.fxDaysWritten,
    });
    return ok(result);
  };
