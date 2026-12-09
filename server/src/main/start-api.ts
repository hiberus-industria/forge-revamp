// forge-api: migra (con bloqueo advisory) y sirve la API.
import { serve } from "@hono/node-server";
import { keycloakIdentityProvider } from "../integrations/keycloak/jwt-identity-provider.ts";
import { createIdentityModule } from "../modules/identity/index.ts";
import { loadEnv } from "../shared/config/env.ts";
import {
  assertServerVersion,
  createDatabase,
  createPool,
  runMigrations,
} from "../shared/db/client.ts";
import { systemClock } from "../shared/kernel/index.ts";
import { createLogger } from "../shared/logging/logger.ts";
import { buildApp } from "./app.ts";

export const startApi = async (): Promise<() => Promise<void>> => {
  const env = loadEnv();
  const logger = createLogger("forge-api", env.LOG_LEVEL);
  const pool = createPool(env.DATABASE_URL);
  await assertServerVersion(pool);
  await runMigrations(pool);
  logger.info("migrations applied");

  const db = createDatabase(pool);
  const identity = createIdentityModule({
    db,
    clock: systemClock,
    identityProvider: keycloakIdentityProvider({
      issuer: env.KEYCLOAK_ISSUER,
      audience: env.KEYCLOAK_AUDIENCE,
      ...(env.KEYCLOAK_JWKS_URL ? { jwksUrl: env.KEYCLOAK_JWKS_URL } : {}),
    }),
  });
  const app = buildApp({ logger, identity });
  const server = serve({ fetch: app.fetch, port: env.PORT }, (info) =>
    logger.info({ port: info.port }, "forge-api listening"),
  );
  return async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
    logger.info("forge-api stopped");
  };
};
