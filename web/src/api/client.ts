import createClient, { type Middleware } from "openapi-fetch";
import type { Session } from "../auth/session.ts";
import type { components, paths } from "./schema.gen.ts";
import { newTraceparent } from "./traceparent.ts";

export type Me = components["schemas"]["Me"];
export type MenuCounters = components["schemas"]["MenuCounters"];
export type Problem = components["schemas"]["Problem"];
/** Lo que distingue un error de otro (09 § API REST): se decide por él, nunca por el texto. */
export type ProblemType = NonNullable<Problem["type"]>;

/** Una respuesta de la API que no es 2xx, tal cual: estado y problema RFC 9457 si lo hay. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: Problem | null,
  ) {
    super(problem?.title ?? `HTTP ${status}`);
    this.name = "ApiError";
  }
}

/** El `type` del problema de una petición fallida; `null` si no falló o no llegó de Forge. */
export const problemType = (error: unknown): ProblemType | null =>
  error instanceof ApiError ? (error.problem?.type ?? null) : null;

/**
 * Cliente tipado de `contracts/openapi.yaml`. Mismo origen que la API (10 § Seguridad): sin CORS.
 * Cada petición lleva el token en memoria y un `traceparent` nuevo; un 401 devuelve al login.
 */
export const createApi = (session: Session) => {
  const auth: Middleware = {
    onRequest({ request }) {
      const token = session.accessToken();
      if (token) request.headers.set("Authorization", `Bearer ${token}`);
      request.headers.set("traceparent", newTraceparent());
      return request;
    },
    onResponse({ response }) {
      if (response.status === 401) void session.signIn();
      return response;
    },
  };
  const client = createClient<paths>({ baseUrl: window.location.origin });
  client.use(auth);
  return client;
};

export type Api = ReturnType<typeof createApi>;

const isProblem = (value: unknown): value is Problem =>
  typeof value === "object" && value !== null && "status" in value && "title" in value;

/**
 * Para TanStack Query: el dato si la respuesta es 2xx; si no, `ApiError`, que la pantalla pinta como
 * estado de error (la librería espera que la consulta lance).
 */
export const unwrap = <T>(result: { data?: T; error?: unknown; response: Response }): T => {
  if (result.data !== undefined) return result.data;
  throw new ApiError(result.response.status, isProblem(result.error) ? result.error : null);
};
