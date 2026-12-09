import { z } from "zod";

/** Configuración del proceso, validada en el arranque. Un valor inválido para el proceso con un error claro. */
const schema = z.object({
  DATABASE_URL: z.string().min(1),
  KEYCLOAK_ISSUER: z.url(),
  KEYCLOAK_AUDIENCE: z.string().min(1).default("forge-api"),
  /** JWKS explícito (p. ej. URL interna de Keycloak); por defecto `<issuer>/protocol/openid-connect/certs`. */
  KEYCLOAK_JWKS_URL: z.url().optional(),
  PORT: z.coerce.number().int().positive().default(8080),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /** Segundos que el worker espera a que forge-api aplique las migraciones (D125). */
  SCHEMA_WAIT_SECONDS: z.coerce.number().int().positive().default(300),
});

export type Env = z.infer<typeof schema>;

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): Env => {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Configuración no válida: ${fields}`);
  }
  return parsed.data;
};
