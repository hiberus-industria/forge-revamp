// Job `catalog.syncRedmine` en pg-boss (D146): cada hora en punto (Madrid), al arrancar el worker y
// cuando un manager pulsa «Sincronizar» o alguien guarda su clave de Redmine. La cola es `stately`
// (como mucho una pasada en cola y una en marcha), así los avisos se deduplican solos. Política de
// reintentos de D138.
//
// GitHub (P2.3c, D151): `catalog.syncGithub` cada 15 min, al arrancar y con «Sincronizar» (cola
// `stately`), y `catalog.githubSignal` por cada webhook aceptado, que relee el recurso (D121).
import { metrics } from "@opentelemetry/api";
import type { PgBoss } from "pg-boss";
import { z } from "zod";
import {
  type CatalogModule,
  CODE_HOST_SIGNAL_JOB,
  type CodeHostSignal,
  SYNC_CODE_HOST_JOB,
  SYNC_TRACKER_JOB,
} from "../../modules/catalog/index.ts";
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

const SIGNAL_QUEUE = { ...JOB_RETRY_POLICY, expireInSeconds: 10 * 60 } as const;

const githubRuns = meter.createCounter("forge.catalog.github.runs", {
  description:
    "Pasadas de la sincronización con GitHub y avisos de webhook releídos, por job y resultado.",
  unit: "{run}",
});
const githubIssues = meter.createCounter("forge.catalog.github.issues", {
  description: "Issues leídas de GitHub por la sincronización, por cambio.",
  unit: "{issue}",
});

const githubChangeRequests = meter.createCounter("forge.catalog.github.change_requests", {
  description: "PRs leídas de GitHub por la sincronización.",
  unit: "{pull_request}",
});

/** Las colas existen aunque el worker aún no haya arrancado: la API puede encolar antes. */
export const createCatalogQueue = async (boss: PgBoss): Promise<void> => {
  await boss.createQueue(SYNC_TRACKER_JOB, QUEUE_OPTIONS);
  await boss.createQueue(SYNC_CODE_HOST_JOB, QUEUE_OPTIONS);
  await boss.createQueue(CODE_HOST_SIGNAL_JOB, SIGNAL_QUEUE);
};

/**
 * Encola una pasada de Redmine y otra de GitHub («Sincronizar», clave guardada). Un error al
 * encolar solo espera al cron.
 */
export const requestCatalogSync = (boss: PgBoss, logger: Logger) => async (): Promise<void> => {
  for (const job of [SYNC_TRACKER_JOB, SYNC_CODE_HOST_JOB]) {
    await boss.send(job, {}).catch((error: unknown) => {
      logger.warn({ err: error, job }, "catalog sync request failed");
    });
  }
};

/** Encola la relectura de un webhook; `false` si no se pudo (el webhook contesta 503). */
export const enqueueCodeHostSignal =
  (boss: PgBoss, logger: Logger) =>
  async (signal: CodeHostSignal): Promise<boolean> =>
    boss.send(CODE_HOST_SIGNAL_JOB, signal).then(
      () => true,
      (error: unknown) => {
        logger.warn({ err: error, signal: signal.kind }, "github signal enqueue failed");
        return false;
      },
    );

const repository = z.object({
  externalId: z.number().int().positive(),
  canonical: z.string().min(1),
  defaultBranch: z.string().nullable(),
  visibility: z.enum(["public", "private", "internal"]).nullable().default(null),
});
const signalSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("issue"), repository, number: z.number().int().positive() }),
  z.object({ kind: z.literal("issue_deleted"), repository, number: z.number().int().positive() }),
  z.object({
    kind: z.literal("issue_transferred"),
    repository,
    number: z.number().int().positive(),
    to: z.object({ repository, number: z.number().int().positive() }),
  }),
  z.object({
    kind: z.literal("branch_created"),
    repository,
    branch: z.string().min(1),
    at: z.iso.datetime(),
  }),
  z.object({ kind: z.literal("repository"), externalId: z.number().int().positive() }),
  z.object({ kind: z.literal("project_item"), nodeId: z.string().min(1) }),
  z.object({ kind: z.literal("change_request"), repository, number: z.number().int().positive() }),
  z.object({
    kind: z.literal("checks"),
    repository,
    headSha: z.string().min(1),
    headBranch: z.string().nullable(),
  }),
]);

const registerGithubJobs = async (
  boss: PgBoss,
  catalog: CatalogModule,
  logger: Logger,
): Promise<void> => {
  const { sync, handle } = catalog.code;
  if (!sync || !handle) {
    logger.warn(
      "github sync disabled: FORGE_GITHUB_APP_ID or FORGE_GITHUB_APP_PRIVATE_KEY not set",
    );
    return;
  }
  await boss.work(SYNC_CODE_HOST_JOB, async () => {
    const result = await sync();
    if (!result.ok) {
      githubRuns.add(1, { "forge.job": SYNC_CODE_HOST_JOB, "forge.result": "error" });
      throw new Error(`github: ${result.error.reason}`);
    }
    const r = result.value;
    githubRuns.add(1, { "forge.job": SYNC_CODE_HOST_JOB, "forge.result": "ok" });
    githubIssues.add(r.issues, { "forge.change": "read" });
    githubIssues.add(r.missing, { "forge.change": "missing" });
    githubIssues.add(r.created, { "forge.change": "created" });
    githubIssues.add(r.relinked, { "forge.change": "relinked" });
    githubChangeRequests.add(r.changeRequests);
    if (r.checksFailed > 0)
      logger.warn({ checksFailed: r.checksFailed }, "github sync: CI unreadable");
    if (r.hiddenRepositories > 0)
      logger.warn({ hiddenRepositories: r.hiddenRepositories }, "github sync: repos unreadable");
    logger.info({ ...r }, "github sync done");
  });
  await boss.work<unknown>(CODE_HOST_SIGNAL_JOB, async ([job]) => {
    const signal = signalSchema.safeParse(job?.data);
    if (!signal.success) {
      githubRuns.add(1, { "forge.job": CODE_HOST_SIGNAL_JOB, "forge.result": "invalid" });
      logger.error({ issues: signal.error.issues }, "github signal: invalid data");
      return;
    }
    const result = await handle(signal.data);
    if (!result.ok) {
      githubRuns.add(1, { "forge.job": CODE_HOST_SIGNAL_JOB, "forge.result": "error" });
      throw new Error(`github: ${result.error.reason}`);
    }
    githubRuns.add(1, { "forge.job": CODE_HOST_SIGNAL_JOB, "forge.result": "ok" });
    logger.info({ signal: signal.data.kind, ...result.value }, "github signal done");
  });
  await boss.schedule(SYNC_CODE_HOST_JOB, "*/15 * * * *", null, { tz: BUSINESS_TIME_ZONE });
  await boss.send(SYNC_CODE_HOST_JOB, {}, { singletonKey: "startup" });
};

export const registerCatalogJobs = async (
  boss: PgBoss,
  catalog: CatalogModule,
  logger: Logger,
): Promise<void> => {
  await createCatalogQueue(boss);
  await registerGithubJobs(boss, catalog, logger);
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
    chargeCodes.add(r.chargeCodesRestored, { "forge.change": "restored" });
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
