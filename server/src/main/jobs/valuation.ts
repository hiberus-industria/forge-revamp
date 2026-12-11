// Job `valuation.value` en pg-boss (D102): barrido cada 5 min, al arrancar el worker (al desplegar
// valora todo lo ingerido) y cuando la ingesta avisa de consumos nuevos o corregidos. La cola es
// `stately`: como mucho uno en cola y uno en marcha, así los avisos se deduplican solos y dos
// barridos nunca avanzan el cursor a la vez (D143).
import { metrics } from "@opentelemetry/api";
import type { PgBoss } from "pg-boss";
import { SNAPSHOT_JOB } from "../../modules/pricing/index.ts";
import { VALUE_JOB, type ValuationModule } from "../../modules/valuation/index.ts";
import type { Logger } from "../../shared/logging/logger.ts";
import type { SweepRecorder } from "../../shared/sweeps/index.ts";
import { JOB_RETRY_POLICY } from "./pricing.ts";

const QUEUE_OPTIONS = { ...JOB_RETRY_POLICY, policy: "stately", expireInSeconds: 30 * 60 } as const;

const meter = metrics.getMeter("forge.valuation");
const valued = meter.createCounter("forge.valuation.written", {
  description: "Valoraciones escritas (nuevas o que cambian) por el barrido de valoración.",
  unit: "{valuation}",
});
const processed = meter.createCounter("forge.valuation.processed", {
  description: "Usos revisados por el barrido de valoración, por paso.",
  unit: "{usage}",
});
const pendingGauge = meter.createGauge("forge.valuation.pending", {
  description: "Usos sin valorar tras la última pasada, por motivo (D144).",
  unit: "{usage}",
});
const runs = meter.createCounter("forge.valuation.runs", {
  description: "Pasadas del barrido de valoración, por resultado.",
  unit: "{run}",
});

/** La cola existe aunque el worker aún no haya arrancado: la API puede encolar antes. */
export const createValuationQueue = (boss: PgBoss): Promise<void> =>
  boss.createQueue(VALUE_JOB, QUEUE_OPTIONS);

/** Despierta el barrido (lo llama la ingesta). Un error al encolar solo retrasa al cron. */
export const wakeValuation = (boss: PgBoss, logger: Logger) => (): void => {
  boss.send(VALUE_JOB, {}).catch((error: unknown) => {
    logger.warn({ err: error }, "valuation wake failed");
  });
};

export const registerValuationJobs = async (
  boss: PgBoss,
  valuation: ValuationModule,
  sweeps: SweepRecorder,
  logger: Logger,
): Promise<void> => {
  await createValuationQueue(boss);
  await boss.work(VALUE_JOB, async () => {
    // Un fallo inesperado (Postgres caído…) queda en sweep_runs para Salud y pg-boss reintenta.
    const r = await valuation.sweep().catch(async (error: unknown) => {
      runs.add(1, { "forge.result": "error" });
      await sweeps.failed(VALUE_JOB, error instanceof Error ? error.message : String(error));
      throw error;
    });
    runs.add(1, { "forge.result": "ok" });
    valued.add(r.written);
    processed.add(r.changed, { "forge.step": "changed" });
    processed.add(r.retried, { "forge.step": "pending" });
    processed.add(r.revalued, { "forge.step": "revalue" });
    for (const [reason, n] of Object.entries(r.pending)) {
      pendingGauge.record(n, { "forge.reason": reason });
    }
    if ((r.pending.no_fx ?? 0) > 0) {
      // Usos más antiguos que el FX cargado (un dispositivo nuevo con historial): el snapshot
      // rellena los huecos desde el uso más antiguo. Como mucho una vez por hora.
      await boss.send(SNAPSHOT_JOB, {}, { singletonKey: "fx-gap", singletonSeconds: 3600 });
    }
    logger.info(
      {
        changed: r.changed,
        retried: r.retried,
        revalued: r.revalued,
        written: r.written,
        pending: r.pending,
      },
      "valuation sweep done",
    );
  });
  await boss.schedule(VALUE_JOB, "*/5 * * * *", {});
  await boss.send(VALUE_JOB, {});
};
