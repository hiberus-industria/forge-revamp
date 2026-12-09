import { z } from "zod";
import { err, ok, type Result } from "../kernel/index.ts";

/**
 * Configuración del proceso, validada en el arranque. Las variables `OTEL_*` no están aquí: las lee
 * el SDK de OpenTelemetry según la especificación (D130, `main/instrumentation.ts`).
 */
const schema = z.object({
  DATABASE_URL: z.string().min(1),
  KEYCLOAK_ISSUER: z.url(),
  KEYCLOAK_AUDIENCE: z.string().min(1).default("forge-api"),
  /**
   * JWKS explícito (p. ej. URL interna de Keycloak); por defecto `<issuer>/protocol/openid-connect/certs`.
   * Vacío = sin definir (el compose generado siempre declara la variable).
   */
  KEYCLOAK_JWKS_URL: z.preprocess((v) => (v === "" ? undefined : v), z.url().optional()),
  PORT: z.coerce.number().int().positive().default(8080),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /** Segundos que el worker espera a que forge-api aplique las migraciones (D125). */
  SCHEMA_WAIT_SECONDS: z.coerce.number().int().positive().default(300),
});

export type Env = z.infer<typeof schema>;

export interface InvalidConfig {
  readonly kind: "invalid_config";
  /** `VARIABLE: motivo`, una por problema. */
  readonly issues: readonly string[];
}

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): Result<Env, InvalidConfig> => {
  const parsed = schema.safeParse(source);
  if (parsed.success) return ok(parsed.data);
  return err({
    kind: "invalid_config",
    issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
  });
};
