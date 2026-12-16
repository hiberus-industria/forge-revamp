// forge-api: migra (con bloqueo advisory) y sirve la API.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { PgBoss } from "pg-boss";
import { ecbSource } from "../integrations/ecb/client.ts";
import { gitHubCliReleases } from "../integrations/github/cli-releases.ts";
import { keycloakIdentityProvider } from "../integrations/keycloak/jwt-identity-provider.ts";
import { modelsDevSource } from "../integrations/modelsdev/client.ts";
import { redmineAccounts } from "../integrations/redmine/client.ts";
import { createDistributionModule, type InstallScripts } from "../modules/distribution/index.ts";
import { createUsageHistory } from "../modules/usage/index.ts";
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
import { composeApi } from "./compose-api.ts";
import { createAttributionQueues } from "./jobs/attribution.ts";
import { createCatalogQueue } from "./jobs/catalog.ts";
import { pgBossSignals } from "./jobs/signals.ts";
import { createTimesheetQueues } from "./jobs/timesheets.ts";
import { createValuationQueue } from "./jobs/valuation.ts";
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
  if (!config.FORGE_GITHUB_WEBHOOK_SECRET) {
    logger.warn("github webhooks disabled: FORGE_GITHUB_WEBHOOK_SECRET not set");
  }
  const { app } = composeApi({
    db,
    clock,
    calendar: calendar.value,
    logger,
    identityProvider: keycloakIdentityProvider({
      issuer: config.KEYCLOAK_ISSUER,
      audience: config.KEYCLOAK_AUDIENCE,
      clients: [
        config.KEYCLOAK_CLI_CLIENT_ID,
        config.KEYCLOAK_WEB_CLIENT_ID,
        ...config.KEYCLOAK_EXTRA_CLIENT_IDS,
      ],
      ...(config.KEYCLOAK_JWKS_URL ? { jwksUrl: config.KEYCLOAK_JWKS_URL } : {}),
    }),
    cliConfig: { issuer: config.KEYCLOAK_ISSUER, clientId: config.KEYCLOAK_CLI_CLIENT_ID },
    webConfig: { issuer: config.KEYCLOAK_ISSUER, clientId: config.KEYCLOAK_WEB_CLIENT_ID },
    spa: spa.value,
    minCliVersion: config.FORGE_MIN_CLI_VERSION,
    launch: config.FORGE_LAUNCH_DATE ? startOfDay(config.FORGE_LAUNCH_DATE as Day) : null,
    usageHistory: createUsageHistory(db),
    priceCatalog: modelsDevSource(),
    fx: ecbSource(),
    tracker: tracker.value
      ? {
          ring: tracker.value.ring,
          accounts: redmineAccounts({ baseUrl: tracker.value.baseUrl }),
        }
      : null,
    githubWebhookSecret: config.FORGE_GITHUB_WEBHOOK_SECRET ?? null,
    distribution: createDistributionModule({
      source: gitHubCliReleases({ repository: config.FORGE_CLI_RELEASES_REPO }),
      cache: config.FORGE_DOWNLOADS_CACHE_DIR,
      publicKey: config.FORGE_RELEASE_PUBLIC_KEY,
      minCliVersion: config.FORGE_MIN_CLI_VERSION,
      scripts: readInstallScripts(),
      clock,
      logger,
    }),
    signals: pgBossSignals(boss, logger),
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
