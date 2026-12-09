import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

/** Respuesta de error RFC 9457 (`application/problem+json`). */
export const problem = (
  c: Context,
  status: ContentfulStatusCode,
  title: string,
  detail?: string,
): Response =>
  c.body(
    JSON.stringify({ type: "about:blank", title, status, ...(detail ? { detail } : {}) }),
    status,
    {
      "Content-Type": "application/problem+json",
    },
  );
