import type { Context } from "hono";
import type { z } from "zod";
import { type AsyncResult, err, fromPromise, ok } from "../kernel/index.ts";

export interface InvalidBody {
  readonly kind: "invalid_body";
  /** `ruta: motivo`, una por problema (para el `detail` del problem+json). */
  readonly issues: readonly string[];
}

export const describeIssues = (error: z.ZodError): string[] =>
  error.issues.map((i) => `${i.path.join(".") || "(cuerpo)"}: ${i.message}`);

/** Lee el cuerpo JSON y lo valida con Zod en el borde (los campos desconocidos se descartan). */
export const parseJsonBody = async <T>(
  c: Context,
  schema: z.ZodType<T>,
): AsyncResult<T, InvalidBody> => {
  const body = await fromPromise(c.req.json<unknown>(), () => null);
  if (!body.ok) return err({ kind: "invalid_body", issues: ["(cuerpo): no es JSON válido"] });
  const parsed = schema.safeParse(body.value);
  return parsed.success
    ? ok(parsed.data)
    : err({ kind: "invalid_body", issues: describeIssues(parsed.error) });
};
