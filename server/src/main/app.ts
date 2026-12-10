import { Hono } from "hono";
import type { DistributionModule } from "../modules/distribution/index.ts";
import {
  type AuthenticatedEnv,
  deviceRoutes,
  type IdentityModule,
  meRoutes,
  myDeviceRoutes,
  requirePerson,
} from "../modules/identity/index.ts";
import type { UsageModule } from "../modules/usage/index.ts";
import { problem } from "../shared/http/problem.ts";
import { type RequestVariables, requestContext } from "../shared/http/request-context.ts";
import type { Logger } from "../shared/logging/logger.ts";

/** Lo que el CLI necesita para autenticarse (`GET /v1/cli/config`). */
export interface CliConfig {
  /** Issuer de Keycloak: el mismo con el que la API valida los tokens. */
  readonly issuer: string;
  readonly clientId: string;
}

export interface AppDeps {
  readonly logger: Logger;
  readonly cliConfig: CliConfig;
  readonly identity: IdentityModule;
  readonly usage: UsageModule;
  readonly distribution: DistributionModule;
}

/** Composición de rutas HTTP. Sin I/O propio: lo reciben los módulos ya construidos. */
export const buildApp = ({
  logger,
  cliConfig,
  identity,
  usage,
  distribution,
}: AppDeps): Hono<{ Variables: RequestVariables }> => {
  const app = new Hono<{ Variables: RequestVariables }>();
  app.use(requestContext(logger));

  app.get("/healthz", (c) => c.json({ status: "ok" as const }));
  // Público y antes de `/v1`: el CLI lo pide antes de tener token. Dar el issuer de la API
  // garantiza que el `iss` de los tokens del device flow es el que la API acepta.
  app.get("/v1/cli/config", (c) =>
    c.json({ issuer: cliConfig.issuer, clientId: cliConfig.clientId }),
  );
  // Distribución del CLI (D134): instaladores, `/downloads/*` y `GET /v1/cli/versions`, públicos.
  app.route("/", distribution.routes);

  const v1 = new Hono<AuthenticatedEnv>();
  v1.use(requirePerson(identity.authenticate));
  v1.route("/me/devices", myDeviceRoutes(identity.devices));
  v1.route("/me", meRoutes());
  v1.route("/devices", deviceRoutes(identity.devices));
  v1.route("/ingest", usage.routes);
  app.route("/v1", v1);

  app.notFound((c) => problem(c, 404, "No encontrado"));
  app.onError((error, c) => {
    c.var.log?.error({ err: error }, "unhandled error");
    return problem(c, 500, "Error interno");
  });
  return app;
};
