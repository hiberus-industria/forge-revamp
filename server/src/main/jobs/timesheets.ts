// Jobs del envío de horas a Redmine (P2.4a2, D160):
// - `timesheets.export` `{ personId, day }`: lleva un día confirmado al gestor. Lo encola confirmar
//   y `timesheets.exportPending`. Cola `stately` con `singletonKey` por persona-día: como mucho uno
//   en cola y uno en marcha por día (F036); el job lee el estado al ejecutarse.
// - `timesheets.exportPending` `{ personId? }`: encola los días con horas por enviar. Cada hora
//   (los `pending` y los fallidos transitorios de todos) y al guardar una clave (los de esa persona,
//   también los rechazados).
// Los errores esperados (gestor caído, 422) quedan en las filas: el job no lanza y el cron reintenta.
import { metrics } from "@opentelemetry/api";
import type { PgBoss } from "pg-boss";
import { z } from "zod";
import {
  EXPORT_JOB,
  EXPORT_PENDING_JOB,
  type PersonDayRef,
  type TimesheetsModule,
} from "../../modules/timesheets/index.ts";
import { BUSINESS_TIME_ZONE, type Day, type Id } from "../../shared/kernel/index.ts";
import type { Logger } from "../../shared/logging/logger.ts";
import type { SweepRecorder } from "../../shared/sweeps/index.ts";
import { JOB_RETRY_POLICY } from "./pricing.ts";

const QUEUE = { ...JOB_RETRY_POLICY, policy: "stately", expireInSeconds: 10 * 60 } as const;

const meter = metrics.getMeter("forge.timesheets");
const runs = meter.createCounter("forge.timesheets.export.runs", {
  description: "Envíos de un día a Redmine, por resultado (hecho, sin clave, día abierto, 401…).",
  unit: "{run}",
});
const entries = meter.createCounter("forge.timesheets.export.entries", {
  description: "Entradas de horas de Forge en Redmine tras un envío, por cambio.",
  unit: "{time_entry}",
});

const exportData = z.object({ personId: z.uuid(), day: z.iso.date() });
const pendingData = z.object({ personId: z.uuid().optional() });

/** Las colas existen aunque el worker aún no haya arrancado: la API puede encolar antes. */
export const createTimesheetQueues = async (boss: PgBoss): Promise<void> => {
  await boss.createQueue(EXPORT_JOB, QUEUE);
  await boss.createQueue(EXPORT_PENDING_JOB, QUEUE);
};

/** Encola el envío de un día. Si no se puede, lo recoge el cron (la fila ya está `pending`). */
export const requestExport =
  (boss: PgBoss, logger: Logger) =>
  (ref: PersonDayRef): void => {
    boss
      .send(EXPORT_JOB, ref, { singletonKey: `${ref.personId}|${ref.day}` })
      .catch((error: unknown) => {
        logger.warn({ err: error }, "timesheet export request failed");
      });
  };

/** Encola la búsqueda de días por enviar (de una persona, al guardar su clave, o de todos). */
export const requestPendingExports =
  (boss: PgBoss, logger: Logger) =>
  (personId?: string): void => {
    boss
      .send(EXPORT_PENDING_JOB, personId ? { personId } : {}, { singletonKey: personId ?? "all" })
      .catch((error: unknown) => {
        logger.warn({ err: error }, "timesheet pending exports request failed");
      });
  };

export const registerTimesheetJobs = async (
  boss: PgBoss,
  timesheets: TimesheetsModule,
  sweeps: SweepRecorder,
  logger: Logger,
): Promise<void> => {
  await createTimesheetQueues(boss);
  const enqueue = requestExport(boss, logger);
  await boss.work<unknown>(EXPORT_JOB, async ([job]) => {
    const data = exportData.safeParse(job?.data);
    if (!data.success) {
      runs.add(1, { "forge.result": "invalid" });
      logger.error({ issues: data.error.issues }, "timesheet export: invalid data");
      return;
    }
    const r = await timesheets.exportDay(data.data.personId as Id<"Person">, data.data.day as Day);
    runs.add(1, { "forge.result": r.kind === "skipped" ? r.reason : r.kind });
    if (r.kind === "done") {
      entries.add(r.sent, { "forge.change": "sent" });
      entries.add(r.deleted, { "forge.change": "deleted" });
      entries.add(r.unchanged, { "forge.change": "unchanged" });
      entries.add(r.failed, { "forge.change": "failed" });
      entries.add(r.rejected, { "forge.change": "rejected" });
    }
    if (r.kind === "unauthorized") logger.warn("timesheet export: redmine key rejected (401)");
    logger.info({ ...r }, "timesheet export done");
  });
  await boss.work<unknown>(EXPORT_PENDING_JOB, async ([job]) => {
    const data = pendingData.safeParse(job?.data ?? {});
    if (!data.success) {
      logger.error({ issues: data.error.issues }, "timesheet pending exports: invalid data");
      return;
    }
    const personId = data.data.personId as Id<"Person"> | undefined;
    // Solo la pasada de todos (la del cron) es la que vigila Salud (D171).
    if (!personId) await sweeps.started(EXPORT_PENDING_JOB);
    const days = await timesheets
      .pendingExports({
        ...(personId ? { personId } : {}),
        // Una clave nueva reintenta también lo que Redmine rechazó (D160).
        includeRejected: personId !== undefined,
      })
      .catch(async (error: unknown) => {
        if (!personId) await sweeps.failed(EXPORT_PENDING_JOB, String(error));
        throw error;
      });
    for (const d of days) enqueue(d);
    if (!personId) await sweeps.succeeded(EXPORT_PENDING_JOB, { processed: days.length });
    logger.info({ days: days.length, person: personId !== undefined }, "timesheet pending exports");
  });
  // A los 15 de cada hora: lejos de la sincronización de Redmine en punto.
  await boss.schedule(EXPORT_PENDING_JOB, "15 * * * *", {}, { tz: BUSINESS_TIME_ZONE });
};
