// forge-api: migra (con bloqueo advisory) y sirve la API.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { PgBoss } from "pg-boss";
import { ecbSource } from "../integrations/ecb/client.ts";
import { gitHubCliReleases } from "../integrations/github/cli-releases.ts";
import { githubWebhookRoutes } from "../integrations/github/webhook.ts";
import { keycloakIdentityProvider } from "../integrations/keycloak/jwt-identity-provider.ts";
import { modelsDevSource } from "../integrations/modelsdev/client.ts";
import { redmineAccounts } from "../integrations/redmine/client.ts";
import { createAttributionModule } from "../modules/attribution/index.ts";
import {
  createCatalogDirectory,
  createCatalogLookups,
  createCatalogModule,
} from "../modules/catalog/index.ts";
import { createDistributionModule, type InstallScripts } from "../modules/distribution/index.ts";
import { createIdentityModule } from "../modules/identity/index.ts";
import { createPeriodsModule } from "../modules/periods/index.ts";
import { createPricingModule } from "../modules/pricing/index.ts";
import { createReportingModule } from "../modules/reporting/index.ts";
import { createTimesheetsModule } from "../modules/timesheets/index.ts";
import { createUsageHistory, createUsageModule } from "../modules/usage/index.ts";
import { createEventCosts, createValuationReads } from "../modules/valuation/index.ts";
import { postgresAuditRecorder } from "../shared/audit/postgres.ts";
import { loadEnv } from "../shared/config/env.ts";
import { loadWorkCalendar } from "../shared/config/work-calendar.ts";
import {
  checkServerVersion,
  createDatabase,
  createPool,
  runMigrations,
} from "../shared/db/client.ts";
import type { SpaBundle } from "../shared/http/spa.ts";
import {
  type AsyncResult,
  type Day,
  err,
  ok,
  type Result,
  startOfDay,
  systemClock,
} from "../shared/kernel/index.ts";
import { createLogger } from "../shared/logging/logger.ts";
import { postgresSweepRecorder } from "../shared/sweeps/postgres.ts";
import { buildApp } from "./app.ts";
import { harnesses, SWEEP_RULES } from "./health.ts";
import { createAttributionQueues, requestRecompute, wakeAttribution } from "./jobs/attribution.ts";
import { createCatalogQueue, enqueueCodeHostSignal, requestCatalogSync } from "./jobs/catalog.ts";
import { createTimesheetQueues, requestExport, requestPendingExports } from "./jobs/timesheets.ts";
import { createValuationQueue, wakeValuation } from "./jobs/valuation.ts";
import type { StartupError, Stop } from "./run-service.ts";
import { trackerConfig } from "./tracker.ts";

/** Scripts de instalación: `server/install/`, junto a `src/` en el repo y en la imagen. */
const INSTALL_DIR = join(import.meta.dirname, "../../install");
/**
 * SPA compilada que lleva la imagen (`/app/web`, P2.1a). Así una imagen nueva la sirve también con
 * el compose anterior, que no define `FORGE_WEB_DIR` (deploy/README.md › Parámetros). En el repo no
 * existe: en local la sirve Vite.
 */
const BUNDLED_WEB_DIR = join(import.meta.dirname, "../../web");

/** SPA compilada (`FORGE_WEB_DIR`): sin su `index.html` no arranca, para no servir una SPA rota. */
const readSpa = (root: string): Result<SpaBundle, StartupError> => {
  const index = join(root, "index.html");
  if (!existsSync(index)) {
    return err({ kind: "invalid_config", issues: [`FORGE_WEB_DIR: falta ${index}`] });
  }
  return ok({ root, indexHtml: readFileSync(index, "utf8") });
};

const readInstallScripts = (): InstallScripts => ({
  sh: readFileSync(join(INSTALL_DIR, "install.sh"), "utf8"),
  ps1: readFileSync(join(INSTALL_DIR, "install.ps1"), "utf8"),
});

export const startApi = async (): AsyncResult<Stop, StartupError> => {
  const env = loadEnv();
  if (!env.ok) return env;
  const { value: config } = env;
  const logger = createLogger("forge-api", config.LOG_LEVEL);
  const tracker = trackerConfig(config);
  if (!tracker.ok) return tracker;
  if (!tracker.value) {
    logger.warn("redmine disabled: FORGE_REDMINE_URL or FORGE_ENCRYPTION_KEYS not set");
  }
  const calendar = loadWorkCalendar();
  if (!calendar.ok) return calendar;
  const year = new Date().getUTCFullYear();
  if (!calendar.value.covers(year)) {
    logger.warn({ year }, "work calendar: no file for this year, using the general rule (D84)");
  }
  const webDir =
    config.FORGE_WEB_DIR ??
    (existsSync(join(BUNDLED_WEB_DIR, "index.html")) ? BUNDLED_WEB_DIR : null);
  const spa = webDir ? readSpa(webDir) : ok(null);
  if (!spa.ok) return spa;
  const pool = createPool(config.DATABASE_URL, (report) =>
    logger.error(report, "postgres idle connection lost"),
  );
  const version = await checkServerVersion(pool);
  if (!version.ok) {
    await pool.end();
    return err(version.error);
  }
  await runMigrations(pool);
  logger.info("migrations applied");

  const db = createDatabase(pool);
  const clock = systemClock;
  const audit = postgresAuditRecorder(db, clock);
  // pg-boss solo para encolar (la ingesta despierta la valoración); los jobs los ejecuta el worker.
  const boss = new PgBoss({
    connectionString: config.DATABASE_URL,
    schema: "pgboss",
    supervise: false,
    schedule: false,
    openTelemetry: { enabled: true, propagateContext: true },
  });
  boss.on("error", (error) => logger.error({ err: error }, "pg-boss error"));
  await boss.start();
  await createValuationQueue(boss);
  await createCatalogQueue(boss);
  await createAttributionQueues(boss);
  await createTimesheetQueues(boss);
  const sweeps = postgresSweepRecorder(db, clock);
  const syncCatalog = requestCatalogSync(boss, logger);
  const recomputeAttribution = requestRecompute(boss, logger);
  const catalog = createCatalogModule({
    db,
    audit,
    clock,
    sweeps,
    requestSync: syncCatalog,
    // Archivar o recuperar un proyecto cambia qué partidas admiten imputación (D147).
    chargeCodesChanged: (ids) => recomputeAttribution({ kind: "charge_codes", ids }),
  });
  const pricing = createPricingModule({
    db,
    audit,
    clock,
    sweeps,
    catalog: modelsDevSource(),
    fx: ecbSource(),
    // `usage` se crea después (necesita identity, que necesita pricing): se lee al llamar.
    usage: { oldestOccurredAt: () => usage.oldestOccurredAt() },
    closedPeriods: createPeriodsModule({ db }),
    unvalued: createValuationReads(db),
  });
  const identity = createIdentityModule({
    db,
    audit,
    clock,
    calendar: calendar.value,
    minCliVersion: config.FORGE_MIN_CLI_VERSION,
    harnesses,
    // reporting se crea después (necesita identity): se lee al llamar.
    serverProblems: () => reporting.health.serverProblems(),
    catalogPending: async () =>
      (await pricing.pendingAliases()) + (await catalog.undecidedProjects()),
    // timesheets se crea después (necesita identity): se lee al llamar.
    unconfirmedDays: (personId) => timesheets.unconfirmedDays(personId),
    ...(tracker.value
      ? {
          tracker: {
            ring: tracker.value.ring,
            accounts: redmineAccounts({ baseUrl: tracker.value.baseUrl }),
            // Una clave nueva puede ver proyectos que nadie veía: se sincroniza ya. Y se envían
            // las horas que esperaban una clave válida (D160).
            onSaved: (personId) => {
              void syncCatalog();
              requestPendingExports(boss, logger)(personId);
            },
            // timesheets se crea después: se lee al llamar.
            hasSentEntries: (personId) => timesheets.hasSentEntries(personId),
            lastExportAt: (personId) => timesheets.lastSentAt(personId),
            onUnreadable: (personId, reason) =>
              logger.error({ personId, reason }, "redmine key cannot be decrypted"),
          },
        }
      : {}),
    identityProvider: keycloakIdentityProvider({
      issuer: config.KEYCLOAK_ISSUER,
      audience: config.KEYCLOAK_AUDIENCE,
      ...(config.KEYCLOAK_JWKS_URL ? { jwksUrl: config.KEYCLOAK_JWKS_URL } : {}),
    }),
  });
  const usage = createUsageModule({
    db,
    devices: identity.devices,
    audit,
    clock,
    changed: (() => {
      const valuation = wakeValuation(boss, logger);
      const attribution = wakeAttribution(boss, logger);
      return () => {
        valuation();
        attribution();
      };
    })(),
  });
  // «Horas» (P2.4a1): la imputación rehace las líneas de los días que cambia; timesheets confirma,
  // reabre y asigna con la imputación. Se crean en ese orden y se leen al llamar.
  const usageHistory = createUsageHistory(db);
  const periods = createPeriodsModule({ db });
  const timesheets = createTimesheetsModule({
    db,
    usage: usageHistory,
    attribution: () => attribution,
    catalog: createCatalogDirectory(db),
    costs: createEventCosts(db),
    periods,
    calendar: calendar.value,
    clock,
    deviceOwned: async (personId, deviceId) =>
      (await identity.devices.activeIdsOf(personId, [deviceId as never])).has(deviceId as never),
    // Confirmar encola el envío; lo hace el worker (D160).
    exportRequested: requestExport(boss, logger),
  });
  const attribution = createAttributionModule({
    db,
    usage: usageHistory,
    catalog: createCatalogLookups(db),
    periods,
    audit,
    sweeps,
    clock,
    daysChanged: (days) => timesheets.refreshDays(days),
  });
  const reporting = createReportingModule({
    db,
    calendar: calendar.value,
    clock,
    personExists: identity.personExists,
    pendingDays: (personId) => timesheets.pendingDays(personId),
    targetOf: (personId, query) => timesheets.currentTarget(personId, query),
    team: () => identity.team.report(),
    sweepRules: SWEEP_RULES,
    launch: config.FORGE_LAUNCH_DATE ? startOfDay(config.FORGE_LAUNCH_DATE as Day) : null,
  });
  const distribution = createDistributionModule({
    source: gitHubCliReleases({ repository: config.FORGE_CLI_RELEASES_REPO }),
    cache: config.FORGE_DOWNLOADS_CACHE_DIR,
    publicKey: config.FORGE_RELEASE_PUBLIC_KEY,
    minCliVersion: config.FORGE_MIN_CLI_VERSION,
    scripts: readInstallScripts(),
    clock,
    logger,
  });
  if (!config.FORGE_GITHUB_WEBHOOK_SECRET) {
    logger.warn("github webhooks disabled: FORGE_GITHUB_WEBHOOK_SECRET not set");
  }
  const githubWebhooks = config.FORGE_GITHUB_WEBHOOK_SECRET
    ? githubWebhookRoutes({
        secret: config.FORGE_GITHUB_WEBHOOK_SECRET,
        clock,
        record: catalog.code.recordDelivery,
        forget: catalog.code.forgetDelivery,
        enqueue: enqueueCodeHostSignal(boss, logger),
      })
    : null;
  const app = buildApp({
    logger,
    githubWebhooks,
    cliConfig: { issuer: config.KEYCLOAK_ISSUER, clientId: config.KEYCLOAK_CLI_CLIENT_ID },
    webConfig: { issuer: config.KEYCLOAK_ISSUER, clientId: config.KEYCLOAK_WEB_CLIENT_ID },
    spa: spa.value,
    identity,
    usage,
    pricing,
    catalog,
    reporting,
    timesheets,
    distribution,
  });
  const server = serve({ fetch: app.fetch, port: config.PORT }, (info) =>
    logger.info({ port: info.port }, "forge-api listening"),
  );
  return ok(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await boss.stop({ graceful: true });
    await pool.end();
    logger.info("forge-api stopped");
  });
};
