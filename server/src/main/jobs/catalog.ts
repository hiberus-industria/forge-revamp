// Job `catalog.syncRedmine` en pg-boss (D146): cada hora en punto (Madrid), al arrancar el worker y
// cuando un manager pulsa «Sincronizar» o alguien guarda su clave de Redmine. La cola es `stately`
// (como mucho una pasada en cola y una en marcha), así los avisos se deduplican solos. Política de
// reintentos de D138.
import { metrics } from "@opentelemetry/api";
import type { PgBoss } from "pg-boss";
import { type CatalogModule, SYNC_TRACKER_JOB } from "../../modules/catalog/index.ts";
import { BUSINESS_TIME_ZONE } from "../../shared/kernel/index.ts";
import type { Logger } from "../../shared/logging/logger.ts";
import { JOB_RETRY_POLICY } from "./pricing.ts";

const QUEUE_OPTIONS = { ...JOB_RETRY_POLICY, policy: "stately", expireInSeconds: 30 * 60 } as const;

const meter = metrics.getMeter("forge.catalog");
const runs = meter.createCounter("forge.catalog.sync.runs", {
  description: "Pasadas de la sincronización con Redmine, por resultado.",
  unit: "{run}",
});
const chargeCodes = meter.createCounter("forge.catalog.charge_codes.changed", {
  description: "Partidas nuevas o cambiadas por la sincronización con Redmine, por cambio.",
  unit: "{charge_code}",
});
const timeEntries = meter.createCounter("forge.catalog.time_entries.changed", {
  description: "Entradas de horas de Redmine escritas o marcadas borradas, por cambio.",
  unit: "{time_entry}",
});
const unreadable = meter.createGauge("forge.catalog.projects.unreadable", {
  description: "Proyectos del catálogo que ninguna clave pudo leer en la última pasada (D52).",
  unit: "{project}",
});
const invalidKeys = meter.createCounter("forge.catalog.keys.invalid", {
  description: "Claves de Redmine que la sincronización marcó inválidas (401).",
  unit: "{key}",
});

/** La cola existe aunque el worker aún no haya arrancado: la API puede encolar antes. */
export const createCatalogQueue = (boss: PgBoss): Promise<void> =>
  boss.createQueue(SYNC_TRACKER_JOB, QUEUE_OPTIONS);

/** Encola una pasada («Sincronizar», clave guardada). Un error al encolar solo espera al cron. */
export const requestCatalogSync = (boss: PgBoss, logger: Logger) => async (): Promise<void> => {
  await boss.send(SYNC_TRACKER_JOB, {}).catch((error: unknown) => {
    logger.warn({ err: error }, "catalog sync request failed");
  });
};

export const registerCatalogJobs = async (
  boss: PgBoss,
  catalog: CatalogModule,
  logger: Logger,
): Promise<void> => {
  await createCatalogQueue(boss);
  const sync = catalog.sync;
  if (!sync) {
    logger.warn("catalog sync disabled: FORGE_REDMINE_URL or FORGE_ENCRYPTION_KEYS not set");
    return;
  }
  await boss.work(SYNC_TRACKER_JOB, async () => {
    const result = await sync();
    if (!result.ok) {
      runs.add(1, { "forge.result": "error" });
      // Lanzar es la forma de pedir a pg-boss que reintente (D138): el error ya es un valor tipado.
      throw new Error(`redmine: ${result.error.reason}`);
    }
    const r = result.value;
    runs.add(1, { "forge.result": "ok" });
    chargeCodes.add(r.chargeCodesWritten - r.chargeCodesMoved, { "forge.change": "written" });
    chargeCodes.add(r.chargeCodesMoved, { "forge.change": "moved" });
    chargeCodes.add(r.chargeCodesDeleted, { "forge.change": "deleted" });
    timeEntries.add(r.timeEntriesWritten, { "forge.change": "written" });
    timeEntries.add(r.timeEntriesDeleted, { "forge.change": "deleted" });
    unreadable.record(r.unreadableProjects);
    invalidKeys.add(r.invalidKeys);
    logger.info({ ...r }, "catalog sync done");
    if (r.keys === 0) logger.warn("catalog sync: nobody has a Redmine key yet");
  });
  await boss.schedule(SYNC_TRACKER_JOB, "0 * * * *", null, {
    tz: BUSINESS_TIME_ZONE,
    missed: "once",
  });
  await boss.send(SYNC_TRACKER_JOB, {}, { singletonKey: "startup" });
};
