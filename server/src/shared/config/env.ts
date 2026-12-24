import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { err, ok, parseDay, type Result } from "../kernel/index.ts";

/** Clave pública de las releases del CLI: `cli/internal/update/key.go` (un test lo comprueba). */
export const RELEASE_PUBLIC_KEY = "JNpOSKQl8hUIOBOtQUMmWTiQTWHUoPuDKofoC43U4s8=";

/**
 * Configuración del proceso, validada en el arranque. Las variables `OTEL_*` no están aquí: las lee
 * el SDK de OpenTelemetry según la especificación (D130, `main/instrumentation.ts`).
 */
const schema = z.object({
  DATABASE_URL: z.string().min(1),
  KEYCLOAK_ISSUER: z.url(),
  KEYCLOAK_AUDIENCE: z.string().min(1).default("forge-api"),
  /** Cliente público del device flow que anuncia `GET /v1/cli/config`. */
  KEYCLOAK_CLI_CLIENT_ID: z.string().min(1).default("forge-cli"),
  /** Cliente público de la SPA (Authorization Code + PKCE) que anuncia `GET /v1/web/config`. */
  KEYCLOAK_WEB_CLIENT_ID: z.string().min(1).default("forge-web"),
  /**
   * Otros clientes cuyos tokens acepta la API, separados por comas (claim `azp`); además de los
   * de CLI y SPA. Solo en local: el cliente de tests `forge-dev-tests` del realm `forge-dev`.
   */
  KEYCLOAK_EXTRA_CLIENT_IDS: z
    .string()
    .default("")
    .transform((v) =>
      v
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== ""),
    ),
  /**
   * Carpeta con la SPA compilada. Sin definir, la que lleva la imagen (`/app/web`) si existe; en el
   * repo no existe y forge-api no sirve la SPA: en local la sirve Vite (D129).
   */
  FORGE_WEB_DIR: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(1).optional()),
  /**
   * JWKS explícito (p. ej. URL interna de Keycloak); por defecto `<issuer>/protocol/openid-connect/certs`.
   * Vacío = sin definir (el compose generado siempre declara la variable).
   */
  KEYCLOAK_JWKS_URL: z.preprocess((v) => (v === "" ? undefined : v), z.url().optional()),
  PORT: z.coerce.number().int().positive().default(8080),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /**
   * Versión mínima del CLI que publica el heartbeat; por debajo, el daemon se actualiza solo (08).
   * Vacío = `0.0.0` (el compose generado siempre declara la variable).
   */
  /**
   * Fecha de lanzamiento (D179, `AAAA-MM-DD` en Madrid): una issue entregada es la cerrada como
   * completada desde ella. La ingesta rechaza los usos anteriores, y los meses cerrados y las PRs de
   * antes se quedan como estaban (D214). Vacío = sin corte.
   */
  FORGE_LAUNCH_DATE: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .refine((v) => parseDay(v) !== null, "fecha AAAA-MM-DD")
      .optional(),
  ),
  FORGE_MIN_CLI_VERSION: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .regex(/^\d+\.\d+\.\d+$/, "versión X.Y.Z")
      .default("0.0.0"),
  ),
  /**
   * Clave pública ed25519 de las releases del CLI (32 bytes en base64, la misma que lleva el CLI,
   * D131): el proxy de `/downloads` no sirve nada que no firme (D134). Con valor por defecto para
   * que una imagen nueva arranque con el compose anterior (el servidor trae `:latest` solo, D126).
   */
  FORGE_RELEASE_PUBLIC_KEY: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .refine((v) => Buffer.from(v, "base64").length === 32, "clave ed25519 de 32 bytes en base64")
      .default(RELEASE_PUBLIC_KEY),
  ),
  /** Repositorio público (`owner/name`) de cuyas GitHub Releases `cli-v*` salen las descargas. */
  FORGE_CLI_RELEASES_REPO: z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/, "owner/name")
    .default("hiberus-industria/forge-revamp"),
  /** Caché de las descargas ya verificadas (disco del contenedor; se rellena sola). */
  FORGE_DOWNLOADS_CACHE_DIR: z.string().min(1).default(join(tmpdir(), "forge-downloads")),
  /**
   * URL base de Redmine (`https://redmine.example.com`). Vacío = sin Redmine: la clave no se puede
   * guardar y `catalog.syncRedmine` no hace nada (una imagen nueva arranca con el compose anterior).
   */
  FORGE_REDMINE_URL: z.preprocess((v) => (v === "" ? undefined : v), z.url().optional()),
  /**
   * Anillo de claves de los secretos de terceros (10 § Seguridad): `versión:<32 bytes en base64>`
   * separadas por comas, la activa primero. Vacío = no se guardan claves de Redmine.
   */
  FORGE_ENCRYPTION_KEYS: z.preprocess((v) => (v === "" ? undefined : v), z.string().optional()),
  /**
   * GitHub App de la organización (D17, D28, P2.3c): id, clave privada (PEM, con los saltos de línea
   * como `\n` o en base64) y organización donde está instalada. Vacíos = sin GitHub: no se leen
   * issues ni ramas (una imagen nueva arranca con el compose anterior).
   */
  FORGE_GITHUB_APP_ID: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().regex(/^\d+$/).optional(),
  ),
  FORGE_GITHUB_APP_PRIVATE_KEY: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().optional(),
  ),
  FORGE_GITHUB_ORG: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .regex(/^[\w.-]+$/)
      .default("hiberus-industria"),
  ),
  /** Secreto del webhook de la App (`X-Hub-Signature-256`). Vacío = `POST /webhooks/github` no existe. */
  FORGE_GITHUB_WEBHOOK_SECRET: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().min(1).optional(),
  ),
  /**
   * URL pública de la SPA (`https://forge.example.com`): el comentario de la PR enlaza a la ficha de
   * la issue (P3.4b). Vacía = la línea de referencia va sin enlace.
   */
  FORGE_WEB_URL: z.preprocess((v) => (v === "" ? undefined : v), z.url().optional()),
  /** Segundos que el worker espera a que forge-api aplique las migraciones (D125). */
  SCHEMA_WAIT_SECONDS: z.coerce.number().int().positive().default(300),
});

export type Env = z.infer<typeof schema>;

export interface InvalidConfig {
  readonly kind: "invalid_config";
  /** `VARIABLE: motivo`, una por problema. */
  readonly issues: readonly string[];
}

const parseEnv = <T>(shape: z.ZodType<T>, source: NodeJS.ProcessEnv): Result<T, InvalidConfig> => {
  const parsed = shape.safeParse(source);
  if (parsed.success) return ok(parsed.data);
  return err({
    kind: "invalid_config",
    issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
  });
};

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): Result<Env, InvalidConfig> =>
  parseEnv(schema, source);

/**
 * Una URL de Postgres bien entendida. El script del corte enseña servidor y base: con el formato
 * `clave=valor` de libpq, o con `#`, `/` o `?` sin escapar en la contraseña, saldría parte de ella. En
 * esos casos la `@` de las credenciales queda fuera del servidor.
 */
const isPostgresUrl = (value: string): boolean => {
  const url = URL.canParse(value) ? new URL(value) : null;
  return (
    url !== null &&
    /^postgres(ql)?:$/.test(url.protocol) &&
    !`${url.pathname}${url.search}${url.hash}`.includes("@")
  );
};

/** Lo único que necesita el script del corte de F4 (`main/cutover.ts`). */
const cutoverSchema = schema.pick({ FORGE_LAUNCH_DATE: true }).extend({
  DATABASE_URL: z.string().refine(isPostgresUrl, "no es una URL de Postgres válida"),
});

export const loadCutoverEnv = (
  source: NodeJS.ProcessEnv,
): Result<z.infer<typeof cutoverSchema>, InvalidConfig> => parseEnv(cutoverSchema, source);
