// Jobs de pricing en pg-boss: `pricing.snapshot` cada día a las 17:30 de Madrid (el BCE publica
// hacia las 16:00) y una vez al arrancar el worker, que hace la carga inicial y rellena los huecos
// de un servidor parado (04 § ACL de precios). Política de reintentos de D138.
import { metrics } from "@opentelemetry/api";
import type { PgBoss } from "pg-boss";
import { type PricingModule, SNAPSHOT_JOB } from "../../modules/pricing/index.ts";
import { BUSINESS_TIME_ZONE } from "../../shared/kernel/index.ts";
import type { Logger } from "../../shared/logging/logger.ts";

/** D138: 5 reintentos con espera exponencial desde 1 min; agotados, el job queda `failed` (Salud). */
export const JOB_RETRY_POLICY = {
  retryLimit: 5,
  retryDelay: 60,
  retryBackoff: true,
  retryDelayMax: 3600,
} as const;

const meter = metrics.getMeter("forge.pricing");
const priceVersions = meter.createCounter("forge.pricing.price_versions", {
  description: "Versiones de precio nuevas guardadas por el snapshot de models.dev.",
  unit: "{version}",
});
const fxDays = meter.createCounter("forge.pricing.fx_days", {
  description: "Días de tipo de cambio escritos por el snapshot del BCE.",
  unit: "d",
});
const fxMissing = meter.createGauge("forge.pricing.fx_days_missing", {
  description: "Días sin tipo de cambio desde el consumo más antiguo tras el último snapshot.",
  unit: "d",
});
const snapshotRuns = meter.createCounter("forge.pricing.snapshot.runs", {
  description: "Ejecuciones del snapshot de precios y tipos de cambio, por resultado.",
  unit: "{run}",
});

export const registerPricingJobs = async (
  boss: PgBoss,
  pricing: PricingModule,
  logger: Logger,
): Promise<void> => {
  await boss.createQueue(SNAPSHOT_JOB, { ...JOB_RETRY_POLICY, expireInSeconds: 15 * 60 });
  await boss.work(SNAPSHOT_JOB, async () => {
    const result = await pricing.snapshot();
    if (!result.ok) {
      snapshotRuns.add(1, { "forge.result": "error", "forge.source": result.error.source });
      // Lanzar es la forma de pedir a pg-boss que reintente (D138): el error ya es un valor tipado.
      throw new Error(`${result.error.source}: ${result.error.kind}: ${result.error.reason}`);
    }
    const r = result.value;
    snapshotRuns.add(1, { "forge.result": "ok" });
    priceVersions.add(r.priceVersions);
    fxDays.add(r.fxDaysWritten);
    fxMissing.record(r.fxDaysMissing);
    logger.info(
      {
        catalogModels: r.catalogModels,
        priceVersions: r.priceVersions,
        initialLoad: r.initialLoad,
        fxDaysWritten: r.fxDaysWritten,
        skippedEntries: r.skippedEntries,
      },
      "pricing snapshot done",
    );
    if (r.missingProviders.length > 0) {
      logger.warn({ providers: r.missingProviders }, "price providers missing from models.dev");
    }
    if (r.fxDaysMissing > 0) logger.warn({ days: r.fxDaysMissing }, "fx days missing");
  });
  await boss.schedule(SNAPSHOT_JOB, "30 17 * * *", null, {
    tz: BUSINESS_TIME_ZONE,
    missed: "once",
  });
  await boss.send(SNAPSHOT_JOB, {}, { singletonKey: "startup" });
};
