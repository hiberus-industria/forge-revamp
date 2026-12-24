import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { parseJsonBody } from "../../../../shared/http/body.ts";
import { PROBLEM_TYPES, problem } from "../../../../shared/http/problem.ts";
import type { RequestVariables } from "../../../../shared/http/request-context.ts";
import type { Authenticate, CurrentPerson } from "../../application/authenticate.ts";
import type { MenuCountersOf } from "../../application/menu.ts";
import type { OnboardingProgress } from "../../application/onboarding.ts";
import type { Role } from "../../domain/person.ts";

export interface AuthenticatedVariables extends RequestVariables {
  current: CurrentPerson;
}

export type AuthenticatedEnv = { Variables: AuthenticatedVariables };

const bearer = (header: string | undefined): string | null => {
  const match = header ? /^Bearer\s+(\S+)$/i.exec(header) : null;
  return match?.[1] ?? null;
};

/**
 * Exige un token válido con algún rol de Forge; deja la persona en `c.var.current`. «No vale» (401)
 * y «no puedo comprobarlo» (503) son respuestas distintas (D216).
 */
export const requirePerson =
  (authenticate: Authenticate): MiddlewareHandler<AuthenticatedEnv> =>
  async (c, next) => {
    const result = await authenticate(bearer(c.req.header("authorization")));
    if (!result.ok) {
      switch (result.error.kind) {
        case "forbidden":
          return problem(
            c,
            403,
            "Sin acceso a Forge",
            "La cuenta no tiene ningún rol de Forge o está desactivada.",
            PROBLEM_TYPES.noAccess,
          );
        case "provider_unavailable":
          c.var.log.warn({ reason: result.error.reason }, "identity provider unavailable");
          return problem(
            c,
            503,
            "No se puede comprobar tu sesión",
            "El servicio de acceso no responde. Prueba de nuevo en unos minutos.",
            PROBLEM_TYPES.identityUnavailable,
          );
        case "unauthenticated":
          c.header("WWW-Authenticate", 'Bearer realm="forge"');
          return problem(c, 401, "No autenticado", "Falta el token de acceso o no es válido.");
      }
    }
    c.set("current", result.value);
    await next();
  };

/** Solo managers (09 § API REST): el resto recibe 403 sin ver nada. Va detrás de `requirePerson`. */
export const requireManager: MiddlewareHandler<AuthenticatedEnv> = async (c, next) => {
  if (!c.var.current.roles.includes("manager")) {
    return problem(c, 403, "Solo para managers", "Hace falta el rol forge-manager.");
  }
  await next();
};

/** Nombre del rol en la API (`contracts/openapi.yaml` › Role). */
const apiRole: Record<Role, "forge-user" | "forge-manager"> = {
  user: "forge-user",
  manager: "forge-manager",
};

// Solo se marcan: lo hecho no se deshace (D169).
const onboardingMarks = z
  .object({ intro: z.literal(true).optional(), dismissed: z.literal(true).optional() })
  .strict();

/**
 * `GET /v1/me`: la persona del token (se crea en su primer acceso), los contadores del menú y
 * Primeros pasos; `PATCH /v1/me/onboarding` marca «Antes de empezar» o «Terminar más tarde».
 */
export const meRoutes = (
  counters: MenuCountersOf,
  onboarding: OnboardingProgress,
): Hono<AuthenticatedEnv> =>
  new Hono<AuthenticatedEnv>()
    .get("/", async (c) => {
      const { person, roles } = c.var.current;
      const [menu, steps] = await Promise.all([counters(c.var.current), onboarding.of(person)]);
      return c.json({
        id: person.id,
        email: person.email,
        name: person.name,
        roles: roles.map((r) => apiRole[r]),
        counters: menu,
        onboarding: steps,
      });
    })
    .patch("/onboarding", async (c) => {
      const body = await parseJsonBody(c, onboardingMarks);
      if (!body.ok) return problem(c, 400, "Petición no válida", body.error.issues.join("; "));
      const marks = { intro: body.value.intro ?? false, dismissed: body.value.dismissed ?? false };
      return c.json(await onboarding.mark(c.var.current.person, marks));
    });
