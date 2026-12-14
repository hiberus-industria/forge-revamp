// Jobs de la imputación en pg-boss (D102):
// - `attribution.resolve`: barrido cada 5 min, al arrancar el worker (al desplegar imputa todo lo
//   ingerido) y cuando la ingesta avisa de consumos nuevos. Cola `stately`: como mucho uno en cola
//   y uno en marcha, así los avisos se deduplican solos y dos barridos nunca avanzan el cursor a la
//   vez (D143).
// - `attribution.recompute`: recálculo con el ámbito mínimo (05) cuando cambia una partida, el
//   campo «Redmine» de una issue o una rama vinculada. El ámbito viaja en el job y se valida aquí.
import { metrics } from "@opentelemetry/api";
import type { PgBoss } from "pg-boss";
import { z } from "zod";
import {
  type AttributionModule,
  RECOMPUTE_JOB,
  RESOLVE_JOB,
  type RecomputeScope,
} from "../../modules/attribution/index.ts";
import type { Logger } from "../../shared/logging/logger.ts";
import type { SweepRecorder } from "../../shared/sweeps/index.ts";
import { JOB_RETRY_POLICY } from "./pricing.ts";

const RESOLVE_QUEUE = { ...JOB_RETRY_POLICY, policy: "stately", expireInSeconds: 30 * 60 } as const;
const RECOMPUTE_QUEUE = { ...JOB_RETRY_POLICY, expireInSeconds: 30 * 60 } as const;

const meter = metrics.getMeter("forge.attribution");
const written = meter.createCounter("forge.attribution.written", {
  description: "Imputaciones escritas (nuevas o que cambian), por job.",
  unit: "{attribution}",
});
const processed = meter.createCounter("forge.attribution.processed", {
  description: "Usos revisados por la imputación, por paso.",
  unit: "{usage}",
});
const statusGauge = meter.createGauge("forge.attribution.usages", {
  description: "Usos imputados tras la última pasada del barrido, por estado.",
  unit: "{usage}",
});
const runs = meter.createCounter("forge.attribution.runs", {
  description: "Pasadas de los jobs de imputación, por job y resultado.",
  unit: "{run}",
});

const uuids = z.array(z.uuid()).min(1);
const scopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("events"), ids: uuids }),
  z.object({ kind: z.literal("work_items"), ids: uuids }),
  z.object({ kind: z.literal("charge_codes"), ids: uuids }),
  z.object({
    kind: z.literal("branches"),
    repositoryId: z.uuid(),
    branches: z.array(z.string().min(1)).min(1),
  }),
  z.object({
    kind: z.literal("issues"),
    repositoryId: z.uuid(),
    numbers: z.array(z.number().int().positive()).min(1),
  }),
]);

/** Las colas existen aunque el worker aún no haya arrancado: la API puede encolar antes. */
export const createAttributionQueues = async (boss: PgBoss): Promise<void> => {
  await boss.createQueue(RESOLVE_JOB, RESOLVE_QUEUE);
  await boss.createQueue(RECOMPUTE_JOB, RECOMPUTE_QUEUE);
};

/** Despierta el barrido (lo llama la ingesta). Un error al encolar solo retrasa al cron. */
export const wakeAttribution = (boss: PgBoss, logger: Logger) => (): void => {
  boss.send(RESOLVE_JOB, {}).catch((error: unknown) => {
    logger.warn({ err: error }, "attribution wake failed");
  });
};

/**
 * Encola un recálculo. Si no se puede encolar, el barrido recoge en su red de seguridad los usos
 * sin resolver; los resueltos esperan al siguiente cambio.
 */
export const requestRecompute =
  (boss: PgBoss, logger: Logger) =>
  async (scope: RecomputeScope): Promise<void> => {
    await boss.send(RECOMPUTE_JOB, scope).catch((error: unknown) => {
      logger.warn({ err: error, scope: scope.kind }, "attribution recompute request failed");
    });
  };

export const registerAttributionJobs = async (
  boss: PgBoss,
  attribution: AttributionModule,
  sweeps: SweepRecorder,
  logger: Logger,
): Promise<void> => {
  await createAttributionQueues(boss);
  await boss.work(RESOLVE_JOB, async () => {
    // Un fallo inesperado (Postgres caído…) queda en sweep_runs para Salud y pg-boss reintenta.
    const r = await attribution.sweep().catch(async (error: unknown) => {
      runs.add(1, { "forge.job": RESOLVE_JOB, "forge.result": "error" });
      await sweeps.failed(RESOLVE_JOB, error instanceof Error ? error.message : String(error));
      throw error;
    });
    runs.add(1, { "forge.job": RESOLVE_JOB, "forge.result": "ok" });
    written.add(r.written, { "forge.job": RESOLVE_JOB });
    processed.add(r.changed, { "forge.step": "changed" });
    processed.add(r.retried, { "forge.step": "unresolved" });
    statusGauge.record(r.resolved, { "forge.status": "resolved" });
    statusGauge.record(r.unresolved, { "forge.status": "unresolved" });
    logger.info({ ...r }, "attribution sweep done");
  });
  await boss.work<unknown>(RECOMPUTE_JOB, async ([job]) => {
    const scope = scopeSchema.safeParse(job?.data);
    if (!scope.success) {
      // Un job mal formado no se arregla reintentando: se descarta con su motivo.
      runs.add(1, { "forge.job": RECOMPUTE_JOB, "forge.result": "invalid" });
      logger.error({ issues: scope.error.issues }, "attribution recompute: invalid scope");
      return;
    }
    const r = await attribution.recompute(scope.data as unknown as RecomputeScope);
    runs.add(1, { "forge.job": RECOMPUTE_JOB, "forge.result": "ok" });
    written.add(r.written, { "forge.job": RECOMPUTE_JOB });
    processed.add(r.seen, { "forge.step": "recompute" });
    logger.info({ scope: scope.data.kind, ...r }, "attribution recompute done");
  });
  await boss.schedule(RESOLVE_JOB, "*/5 * * * *", {});
  await boss.send(RESOLVE_JOB, {});
};
