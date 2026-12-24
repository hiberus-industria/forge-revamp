// forge-worker: espera a que forge-api migre (D125) y arranca pg-boss.
import { PgBoss } from "pg-boss";
import { ecbSource } from "../integrations/ecb/client.ts";
import { githubApp } from "../integrations/github/client.ts";
import { modelsDevSource } from "../integrations/modelsdev/client.ts";
import { redmineTimeEntrySink, redmineTracker } from "../integrations/redmine/client.ts";
import { createAttributionModule } from "../modules/attribution/index.ts";
import {
  createCatalogDirectory,
  createCatalogLookups,
  createCatalogModule,
} from "../modules/catalog/index.ts";
import { createTrackerKeyStore } from "../modules/identity/index.ts";
import { createPeriodsModule } from "../modules/periods/index.ts";
import { createPricingModule } from "../modules/pricing/index.ts";
import { createPrComments, createReadModelRefresh } from "../modules/reporting/index.ts";
import { createTimesheetsModule } from "../modules/timesheets/index.ts";
import { createUsageHistory } from "../modules/usage/index.ts";
import { createEventCosts, createValuationModule } from "../modules/valuation/index.ts";
import { postgresAuditRecorder } from "../shared/audit/postgres.ts";
import { loadEnv } from "../shared/config/env.ts";
import { loadWorkCalendar } from "../shared/config/work-calendar.ts";
import {
  checkServerVersion,
  createDatabase,
  createPool,
  waitForSchema,
} from "../shared/db/client.ts";
import { type AsyncResult, type Day, ok, startOfDay, systemClock } from "../shared/kernel/index.ts";
import { createLogger } from "../shared/logging/logger.ts";
import { postgresSweepRecorder } from "../shared/sweeps/postgres.ts";
import { githubConfig } from "./github.ts";
import { registerAttributionJobs, requestRecompute } from "./jobs/attribution.ts";
import { registerCatalogJobs } from "./jobs/catalog.ts";
import { registerPricingJobs } from "./jobs/pricing.ts";
import { registerReportingJobs, requestPrComment } from "./jobs/reporting.ts";
import { registerTimesheetJobs, requestExport } from "./jobs/timesheets.ts";
import { registerValuationJobs } from "./jobs/valuation.ts";
import { prCommentLabels } from "./pr-comment.ts";
import type { StartupError, Stop } from "./run-service.ts";
import { resealTrackerKeys, trackerConfig } from "./tracker.ts";

export const startWorker = async (): AsyncResult<Stop, StartupError> => {
  const env = loadEnv();
  if (!env.ok) return env;
  const { value: config } = env;
  const logger = createLogger("forge-worker", config.LOG_LEVEL);
  const tracker = trackerConfig(config);
  if (!tracker.ok) return tracker;
  const github = githubConfig(config);
  if (!github.ok) return github;
  const calendar = loadWorkCalendar();
  if (!calendar.ok) return calendar;
  const app = github.value ? githubApp(github.value) : null;
  const codeHost = app?.codeHost ?? null;
  const pool = createPool(config.DATABASE_URL, (report) =>
    logger.error(report, "postgres idle connection lost"),
  );
  const ready = await checkServerVersion(pool).then(async (version) =>
    version.ok ? waitForSchema(pool, { timeoutMs: config.SCHEMA_WAIT_SECONDS * 1000 }) : version,
  );
  if (!ready.ok) {
    await pool.end();
    return ready;
  }
  const db = createDatabase(pool);
  const clock = systemClock;
  // pg-boss gestiona su propio esquema (`pgboss`). Cada módulo registra sus jobs.
  // OpenTelemetry (D130): spans `send`/`process {queue}` y métricas de mensajería; con
  // `propagateContext` el job continúa la traza de quien lo encoló.
  const boss = new PgBoss({
    connectionString: config.DATABASE_URL,
    schema: "pgboss",
    openTelemetry: { enabled: true, propagateContext: true },
  });
  boss.on("error", (error) => logger.error({ err: error }, "pg-boss error"));
  const sweeps = postgresSweepRecorder(db, clock);
  const usage = createUsageHistory(db);
  const periods = createPeriodsModule({ db });
  const pricing = createPricingModule({
    db,
    audit: postgresAuditRecorder(db, clock),
    clock,
    sweeps,
    catalog: modelsDevSource(),
    fx: ecbSource(),
    usage,
    closedPeriods: periods,
    // valuation se crea después (necesita pricing): se lee al llamar.
    unvalued: { countByAlias: () => valuation.countByAlias() },
    aliasUses: { mainSubscription: (alias) => valuation.mainSubscription(alias) },
  });
  const valuation = createValuationModule({ db, usage, pricing, periods, sweeps, clock });
  const keyStore = tracker.value
    ? createTrackerKeyStore({
        db,
        ring: tracker.value.ring,
        clock,
        onUnreadable: (personId, reason) =>
          logger.error({ personId, reason }, "redmine key cannot be decrypted"),
      })
    : null;
  // Antes de los jobs, que usan las claves.
  if (keyStore) await resealTrackerKeys(keyStore, logger);
  const recomputeAttribution = requestRecompute(boss, logger);
  const catalog = createCatalogModule({
    db,
    audit: postgresAuditRecorder(db, clock),
    clock,
    sweeps,
    // Partidas borradas, movidas, cerradas o reabiertas en Redmine (D119).
    chargeCodesChanged: (ids) => recomputeAttribution({ kind: "charge_codes", ids }),
    // Campo «Redmine», ramas vinculadas e issues nuevas de GitHub (P2.3c).
    workItemsChanged: (change) => recomputeAttribution(change),
    // Comentario final de la PR al mergearse (P3.1).
    changeRequestMerged: requestPrComment(boss, logger),
    ...(codeHost ? { codeHost } : {}),
    ...(tracker.value && keyStore
      ? {
          tracker: {
            source: redmineTracker({ baseUrl: tracker.value.baseUrl }),
            keys: {
              usable: () => keyStore.usable(),
              markInvalid: (personId) => keyStore.markInvalid(personId),
              personsByTrackerUser: async () =>
                new Map(
                  [...(await keyStore.personsByTrackerUser())].map(([u, p]) => [String(u), p]),
                ),
            },
          },
        }
      : {}),
  });

  // Los barridos y recálculos rehacen las líneas de «Horas» de los días que cambian (P2.4a1).
  const timesheets = createTimesheetsModule({
    db,
    usage,
    attribution: () => attribution,
    catalog: createCatalogDirectory(db),
    costs: createEventCosts(db),
    periods,
    calendar: calendar.value,
    audit: postgresAuditRecorder(db, clock),
    clock,
    // El worker no sirve `forge use`: nadie pregunta por dispositivos aquí.
    deviceOwned: async () => false,
    // El worker no confirma días; si lo hiciera, el envío iría a la cola igual.
    exportRequested: requestExport(boss, logger),
    // Envío de horas a Redmine con la clave de cada persona (P2.4a2, D160).
    ...(tracker.value && keyStore
      ? {
          sink: redmineTimeEntrySink({ baseUrl: tracker.value.baseUrl }),
          keys: {
            keyOf: (personId) => keyStore.keyOf(personId),
            markInvalid: (personId) => keyStore.markInvalid(personId),
          },
        }
      : {}),
  });
  const attribution = createAttributionModule({
    db,
    usage,
    catalog: createCatalogLookups(db),
    periods,
    audit: postgresAuditRecorder(db, clock),
    sweeps,
    clock,
    daysChanged: async (days) => {
      // Un fallo al rehacer líneas no deshace la imputación: «Horas» lo rehace al leer el día.
      await timesheets.refreshDays(days).catch((error: unknown) => {
        logger.warn({ err: error, days: days.length }, "timesheet refresh failed");
      });
    },
  });

  await boss.start();
  await registerPricingJobs(boss, pricing, logger);
  await registerValuationJobs(boss, valuation, sweeps, logger);
  await registerCatalogJobs(boss, catalog, logger);
  await registerAttributionJobs(boss, attribution, sweeps, logger);
  await registerTimesheetJobs(boss, timesheets, sweeps, logger);
  await registerReportingJobs(
    boss,
    app
      ? createPrComments({
          db,
          comments: app.comments,
          labels: prCommentLabels,
          sweeps,
          clock,
          launch: config.FORGE_LAUNCH_DATE ? startOfDay(config.FORGE_LAUNCH_DATE as Day) : null,
          webUrl: config.FORGE_WEB_URL ?? null,
        })
      : null,
    () => createReadModelRefresh({ db, sweeps })(),
    logger,
  );
  logger.info("forge-worker started");
  return ok(async () => {
    await boss.stop({ graceful: true });
    await pool.end();
    logger.info("forge-worker stopped");
  });
};
