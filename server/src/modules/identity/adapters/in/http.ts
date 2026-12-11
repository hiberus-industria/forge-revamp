import { Hono, type MiddlewareHandler } from "hono";
import { problem } from "../../../../shared/http/problem.ts";
import type { RequestVariables } from "../../../../shared/http/request-context.ts";
import type { Authenticate, CurrentPerson } from "../../application/authenticate.ts";
import type { MenuCountersOf } from "../../application/menu.ts";
import type { Role } from "../../domain/person.ts";

export interface AuthenticatedVariables extends RequestVariables {
  current: CurrentPerson;
}

export type AuthenticatedEnv = { Variables: AuthenticatedVariables };

const bearer = (header: string | undefined): string | null => {
  const match = header ? /^Bearer\s+(\S+)$/i.exec(header) : null;
  return match?.[1] ?? null;
};

/** Exige un token válido con algún rol de Forge; deja la persona en `c.var.current`. */
export const requirePerson =
  (authenticate: Authenticate): MiddlewareHandler<AuthenticatedEnv> =>
  async (c, next) => {
    const result = await authenticate(bearer(c.req.header("authorization")));
    if (!result.ok) {
      if (result.error === "forbidden") {
        return problem(
          c,
          403,
          "Sin acceso a Forge",
          "La cuenta no tiene ningún rol de Forge o está desactivada.",
        );
      }
      c.header("WWW-Authenticate", 'Bearer realm="forge"');
      return problem(c, 401, "No autenticado", "Falta el token de acceso o no es válido.");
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

/** `GET /v1/me`: la persona del token (se crea en su primer acceso) y los contadores del menú. */
export const meRoutes = (counters: MenuCountersOf): Hono<AuthenticatedEnv> =>
  new Hono<AuthenticatedEnv>().get("/", async (c) => {
    const { person, roles } = c.var.current;
    return c.json({
      id: person.id,
      email: person.email,
      name: person.name,
      roles: roles.map((r) => apiRole[r]),
      counters: await counters(c.var.current),
    });
  });
