// forge-api: migra (con bloqueo advisory) y sirve la API.
import { serve } from "@hono/node-server";
import { keycloakIdentityProvider } from "../integrations/keycloak/jwt-identity-provider.ts";
import { createIdentityModule } from "../modules/identity/index.ts";
import { createUsageModule } from "../modules/usage/index.ts";
import { postgresAuditRecorder } from "../shared/audit/postgres.ts";
import { loadEnv } from "../shared/config/env.ts";
import {
  checkServerVersion,
  createDatabase,
  createPool,
  runMigrations,
} from "../shared/db/client.ts";
import { type AsyncResult, err, ok, systemClock } from "../shared/kernel/index.ts";
import { createLogger } from "../shared/logging/logger.ts";
import { buildApp } from "./app.ts";
import type { StartupError, Stop } from "./run-service.ts";

export const startApi = async (): AsyncResult<Stop, StartupError> => {
  const env = loadEnv();
  if (!env.ok) return env;
  const { value: config } = env;
  const logger = createLogger("forge-api", config.LOG_LEVEL);
  const pool = createPool(config.DATABASE_URL);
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
  const identity = createIdentityModule({
    db,
    audit,
    clock,
    minCliVersion: config.FORGE_MIN_CLI_VERSION,
    identityProvider: keycloakIdentityProvider({
      issuer: config.KEYCLOAK_ISSUER,
      audience: config.KEYCLOAK_AUDIENCE,
      ...(config.KEYCLOAK_JWKS_URL ? { jwksUrl: config.KEYCLOAK_JWKS_URL } : {}),
    }),
  });
  const usage = createUsageModule({ db, devices: identity.devices, audit, clock });
  const app = buildApp({
    logger,
    cliConfig: { issuer: config.KEYCLOAK_ISSUER, clientId: config.KEYCLOAK_CLI_CLIENT_ID },
    identity,
    usage,
  });
  const server = serve({ fetch: app.fetch, port: config.PORT }, (info) =>
    logger.info({ port: info.port }, "forge-api listening"),
  );
  return ok(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
    logger.info("forge-api stopped");
  });
};
