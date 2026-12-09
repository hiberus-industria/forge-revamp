import { Hono } from "hono";
import {
  type AuthenticatedEnv,
  type IdentityModule,
  meRoutes,
  requirePerson,
} from "../modules/identity/index.ts";
import { problem } from "../shared/http/problem.ts";
import { type RequestVariables, requestContext } from "../shared/http/request-context.ts";
import type { Logger } from "../shared/logging/logger.ts";

export interface AppDeps {
  readonly logger: Logger;
  readonly identity: IdentityModule;
}

/** Composición de rutas HTTP. Sin I/O propio: lo reciben los módulos ya construidos. */
export const buildApp = ({ logger, identity }: AppDeps): Hono<{ Variables: RequestVariables }> => {
  const app = new Hono<{ Variables: RequestVariables }>();
  app.use(requestContext(logger));

  app.get("/healthz", (c) => c.json({ status: "ok" as const }));

  const v1 = new Hono<AuthenticatedEnv>();
  v1.use(requirePerson(identity.authenticate));
  v1.route("/me", meRoutes());
  app.route("/v1", v1);

  app.notFound((c) => problem(c, 404, "No encontrado"));
  app.onError((error, c) => {
    c.var.log?.error({ err: error }, "unhandled error");
    return problem(c, 500, "Error interno");
  });
  return app;
};
