import { ApiError, problemType } from "./client.ts";

// Qué se enseña de una lectura de la API (D220): lo que ya se ve se conserva aunque falle la
// siguiente; solo lo sustituye que Forge conteste que no se puede ver (403) o que no existe (404).

/** Lo que hace falta saber de una consulta de TanStack Query. */
interface Query<T> {
  readonly data: T | undefined;
  readonly error: Error | null;
}

/**
 * El 403 o el 404 con el que contesta Forge; `null` en cualquier otro caso. Los de un proxy no
 * llevan el problema de la API y son un fallo pasajero más (D216).
 */
export const denied = (error: unknown): 403 | 404 | null => {
  if (!(error instanceof ApiError) || error.problem === null) return null;
  return error.status === 403 || error.status === 404 ? error.status : null;
};

/** El dato que se enseña, si lo hay, y si falló la lectura sin nada que enseñar. */
export const reading = <T>(query: Query<T>): { data: T | undefined; failed: boolean } => {
  const data = denied(query.error) ? undefined : query.data;
  return { data, failed: data === undefined && query.error !== null };
};

/** El marco de la aplicación según `/v1/me`: una cuenta sin acceso lo sustituye siempre. */
export type FrameState = "loading" | "failed" | "no_access" | "ready";

export const frameState = (me: Query<unknown>): FrameState => {
  if (problemType(me.error) === "urn:forge:no-access") return "no_access";
  if (me.data !== undefined) return "ready";
  return me.error ? "failed" : "loading";
};
