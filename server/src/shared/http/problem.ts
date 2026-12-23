import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

/**
 * Los errores que el CLI y la SPA tienen que distinguir (D216, 09 § API REST): deciden por su
 * `type`, nunca por el texto. El resto va con `about:blank`.
 */
export const PROBLEM_TYPES = {
  /** 403: la cuenta no tiene ningún rol de Forge o la persona está desactivada. */
  noAccess: "urn:forge:no-access",
  /** 403: dispositivo revocado, de otra persona o que no consta. */
  deviceNotAllowed: "urn:forge:device-not-allowed",
  /** 503: no se puede comprobar el token. */
  identityUnavailable: "urn:forge:identity-unavailable",
  /** 503: este servidor no tiene gestor de tareas. */
  trackerNotConfigured: "urn:forge:tracker-not-configured",
} as const;

export type ProblemType = (typeof PROBLEM_TYPES)[keyof typeof PROBLEM_TYPES];

/** Respuesta de error RFC 9457 (`application/problem+json`). */
export const problem = (
  c: Context,
  status: ContentfulStatusCode,
  title: string,
  detail?: string,
  type: ProblemType | "about:blank" = "about:blank",
): Response =>
  c.body(JSON.stringify({ type, title, status, ...(detail ? { detail } : {}) }), status, {
    "Content-Type": "application/problem+json",
  });
