import { Hono } from "hono";
import { z } from "zod";
import { parseJsonBody } from "../../../../shared/http/body.ts";
import { PROBLEM_TYPES, problem } from "../../../../shared/http/problem.ts";
import type { StoredTrackerKey } from "../../application/ports.ts";
import type { TrackerKeys } from "../../application/tracker-key.ts";
import type { AuthenticatedEnv } from "./http.ts";

const view = (key: StoredTrackerKey, lastExportAt: Date | null) => ({
  login: key.login,
  last4: key.last4,
  invalid: key.invalidAt !== null,
  updatedAt: key.updatedAt.toISOString(),
  lastExportAt: lastExportAt?.toISOString() ?? null,
});

const notConfigured = (c: Parameters<typeof problem>[0]) =>
  problem(
    c,
    503,
    "Redmine no está configurado",
    "Este servidor no tiene la URL de Redmine o el anillo de claves.",
    PROBLEM_TYPES.trackerNotConfigured,
  );

const body = z.object({ apiKey: z.string().trim().min(8).max(128).regex(/^\S+$/, "sin espacios") });

/**
 * `GET/PUT/DELETE /v1/me/credentials/redmine` (09 § Yo). Sin gestor configurado
 * (`FORGE_REDMINE_URL` o el anillo de claves vacíos), `keys` es nulo y responde 503.
 */
export const trackerKeyRoutes = (keys: TrackerKeys | null): Hono<AuthenticatedEnv> =>
  new Hono<AuthenticatedEnv>()
    .use(async (c, next) => {
      if (!keys) return notConfigured(c);
      await next();
    })
    .get("/", async (c) => {
      const key = await keys?.get(c.var.current.person.id);
      if (!key || !keys) return problem(c, 404, "Sin clave de Redmine");
      return c.json(view(key, await keys.lastExportAt(key.personId)));
    })
    .put("/", async (c) => {
      if (!keys) return notConfigured(c);
      const parsed = await parseJsonBody(c, body);
      if (!parsed.ok) return problem(c, 400, "Cuerpo no válido", parsed.error.issues.join("; "));
      const result = await keys.save(c.var.current.person, parsed.value.apiKey);
      if (result.ok) {
        return c.json(view(result.value, await keys.lastExportAt(result.value.personId)));
      }
      switch (result.error.kind) {
        case "invalid_key":
          return problem(c, 422, "Clave no válida", "Redmine no acepta esta clave de acceso.");
        case "email_hidden":
          return problem(
            c,
            422,
            "Redmine no muestra el email de tu cuenta",
            "Forge necesita comprobar que la clave es tuya por el email. En Redmine, ve a Mi cuenta › Preferencias, desmarca «Ocultar mi dirección de correo», guarda y vuelve a probar.",
          );
        case "email_mismatch":
          return problem(
            c,
            422,
            "La clave es de otra persona",
            "El email de esa cuenta de Redmine no es el tuyo. Copia la clave desde tu cuenta (Mi cuenta › Clave de acceso a la API).",
          );
        case "account_taken":
          return problem(
            c,
            409,
            "Cuenta de Redmine ya usada",
            "Esa cuenta de Redmine ya es de otra persona de Forge.",
          );
        case "account_changed":
          return problem(
            c,
            409,
            "Otra cuenta de Redmine",
            "Ya enviaste horas con otra cuenta de Redmine: Forge no puede cambiarla.",
          );
        case "unavailable":
          return problem(c, 502, "Redmine no responde", "Prueba de nuevo en unos minutos.");
      }
    })
    .delete("/", async (c) =>
      (await keys?.remove(c.var.current.person.id))
        ? c.body(null, 204)
        : problem(c, 404, "Sin clave de Redmine"),
    );
