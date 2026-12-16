// Job `reporting.refresh` (07 § Vistas de lectura): cada 5 min rehace las vistas materializadas
// de la unidad de trabajo si algo cambió (y al arrancar el worker). Cola `singleton`.
// Job `reporting.prComment` (05 § Coste por PR): cada 15 min revisa las PRs vivas y edita el
// comentario de las que cambiaron (el debounce); al mergearse una PR, catalog la encola sola para
// publicar el comentario final. Cola `singleton`: una pasada a la vez, así dos pasadas nunca
// publican dos comentarios en la misma PR. Una pasada con fallos no se reintenta: la siguiente del
// cron lo vuelve a intentar y Salud la muestra (D171).
import { metrics } from "@opentelemetry/api";
import type { PgBoss } from "pg-boss";
import { z } from "zod";
import {
  PR_COMMENT_JOB,
  type PrCommentResult,
  REFRESH_JOB,
  type RefreshResult,
} from "../../modules/reporting/index.ts";
import { BUSINESS_TIME_ZONE, type Id } from "../../shared/kernel/index.ts";
import type { Logger } from "../../shared/logging/logger.ts";

type ChangeRequestId = Id<"ChangeRequest">;

const QUEUE_OPTIONS = { policy: "singleton", retryLimit: 0, expireInSeconds: 30 * 60 } as const;

const meter = metrics.getMeter("forge.reporting");
const comments = meter.createCounter("forge.reporting.pr_comments", {
  description:
    "Comentarios de coste de PR por resultado (creado, editado, sin cambios, omitido, error).",
  unit: "{comment}",
});

const refreshes = meter.createCounter("forge.reporting.refreshes", {
  description: "Pasadas de reporting.refresh por resultado (rehechas o sin cambios).",
  unit: "{refresh}",
});

/** Las colas existen aunque el worker aún no haya arrancado. */
export const createReportingQueue = async (boss: PgBoss): Promise<void> => {
  await boss.createQueue(PR_COMMENT_JOB, QUEUE_OPTIONS);
  await boss.createQueue(REFRESH_JOB, {
    policy: "singleton",
    retryLimit: 0,
    expireInSeconds: 15 * 60,
  });
};

/** Encola el comentario final de una PR recién mergeada. Un error solo espera al cron. */
export const requestPrComment =
  (boss: PgBoss, logger: Logger) =>
  async (id: ChangeRequestId): Promise<void> => {
    await boss.send(PR_COMMENT_JOB, { ids: [id] }).catch((error: unknown) => {
      logger.warn({ err: error }, "pr comment request failed");
    });
  };

const data = z
  .object({ ids: z.array(z.uuid()).optional() })
  .nullable()
  .optional();

export const registerReportingJobs = async (
  boss: PgBoss,
  publish: ((ids: readonly ChangeRequestId[] | null) => Promise<PrCommentResult>) | null,
  refresh: () => Promise<RefreshResult>,
  logger: Logger,
): Promise<void> => {
  await createReportingQueue(boss);
  await boss.work(REFRESH_JOB, async () => {
    const r = await refresh();
    refreshes.add(1, { "forge.result": r.refreshed ? "refreshed" : "unchanged" });
    if (r.refreshed) logger.info("read models refreshed");
  });
  await boss.schedule(REFRESH_JOB, "*/5 * * * *", {}, { tz: BUSINESS_TIME_ZONE });
  await boss.send(REFRESH_JOB, {});
  if (!publish) {
    logger.warn(
      "pr comments disabled: FORGE_GITHUB_APP_ID or FORGE_GITHUB_APP_PRIVATE_KEY not set",
    );
    return;
  }
  await boss.work<unknown>(PR_COMMENT_JOB, async ([job]) => {
    const parsed = data.safeParse(job?.data);
    const ids = parsed.success && parsed.data?.ids ? (parsed.data.ids as ChangeRequestId[]) : null;
    const r = await publish(ids);
    comments.add(r.created, { "forge.result": "created" });
    comments.add(r.updated, { "forge.result": "updated" });
    comments.add(r.unchanged, { "forge.result": "unchanged" });
    comments.add(r.skipped, { "forge.result": "skipped" });
    comments.add(r.failed, { "forge.result": "error" });
    const log = { ...r, scope: ids === null ? "all" : "merged" };
    if (r.failed > 0) logger.warn(log, "pr comments done with errors");
    else logger.info(log, "pr comments done");
  });
  await boss.schedule(PR_COMMENT_JOB, "*/15 * * * *", {}, { tz: BUSINESS_TIME_ZONE });
};
