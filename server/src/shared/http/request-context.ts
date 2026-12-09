import { randomUUID } from "node:crypto";
import { trace } from "@opentelemetry/api";
import { ATTR_HTTP_ROUTE } from "@opentelemetry/semantic-conventions";
import type { MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import type { Logger } from "../logging/logger.ts";

export interface RequestVariables {
  requestId: string;
  log: Logger;
}

const REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/;

/** Sondeos de salud (Docker, Aspire): su línea de log va a `debug` para no llenar el backend. */
const PROBE_PATHS = new Set(["/healthz"]);

/**
 * Asigna `requestId` (respeta el del proxy si es válido), un logger hijo y una línea de log por
 * petición. Completa el span HTTP del servidor (D130) con la ruta de Hono: `http.route` y nombre
 * `{método} {ruta}` (convenciones semánticas HTTP estables), sin ids en el nombre.
 */
export const requestContext =
  (logger: Logger): MiddlewareHandler<{ Variables: RequestVariables }> =>
  async (c, next) => {
    const incoming = c.req.header("x-request-id");
    const requestId = incoming && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    const log = logger.child({ requestId });
    c.set("requestId", requestId);
    c.set("log", log);
    const started = performance.now();
    await next();
    const route = routePath(c, -1);
    if (route && !route.endsWith("*")) {
      const span = trace.getActiveSpan();
      span?.setAttribute(ATTR_HTTP_ROUTE, route);
      span?.updateName(`${c.req.method} ${route}`);
    }
    c.header("X-Request-Id", requestId);
    const level = PROBE_PATHS.has(c.req.path) ? "debug" : "info";
    log[level](
      {
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        ms: Math.round(performance.now() - started),
      },
      "request",
    );
  };
