// ACL de Keycloak: traduce los claims de un access token a la identidad del dominio (04-acl § Keycloak).
import { createRemoteJWKSet, errors, type JWTPayload, type JWTVerifyGetKey, jwtVerify } from "jose";
import { z } from "zod";
import type {
  IdentityProvider,
  Role,
  TokenError,
  VerifiedIdentity,
} from "../../modules/identity/index.ts";
import { andThen, err, fromPromise, ok, type Result } from "../../shared/kernel/index.ts";

/** Roles de cliente de `forge-api` en Keycloak → roles de Forge. Cualquier otro rol se ignora. */
const ROLES: Record<string, Role> = { "forge-user": "user", "forge-manager": "manager" };

const claims = z.object({
  sub: z.string().min(1),
  email: z.string().min(3),
  name: z.string().optional(),
  preferred_username: z.string().optional(),
  resource_access: z
    .record(z.string(), z.object({ roles: z.array(z.string()).default([]) }))
    .optional(),
});

/** Claims ya verificados (firma, emisor, audiencia, caducidad) → identidad. Sin email no hay persona. */
export const toIdentity = (payload: JWTPayload, audience: string): VerifiedIdentity | null => {
  const parsed = claims.safeParse(payload);
  if (!parsed.success) return null;
  const c = parsed.data;
  const clientRoles = c.resource_access?.[audience]?.roles ?? [];
  const roles = [...new Set(clientRoles.flatMap((r) => (ROLES[r] ? [ROLES[r]] : [])))];
  return {
    subject: c.sub,
    email: c.email.toLowerCase(),
    name: c.name ?? c.preferred_username ?? c.email,
    roles,
  };
};

/** El token lo pidió un cliente de Forge (`azp`); sin `azp` no se sabe quién lo pidió. */
export const isForgeClient = (payload: JWTPayload, clients: readonly string[]): boolean =>
  typeof payload.azp === "string" && clients.includes(payload.azp);

export interface KeycloakOptions {
  /** `https://<keycloak>/realms/<realm>` (claim `iss`). */
  readonly issuer: string;
  /** Cliente `forge-api` (claim `aud`, puesto por el mapper de audiencia). */
  readonly audience: string;
  /**
   * Clientes de Forge que pueden presentar el token (claim `azp`). En un realm compartido, con
   * full scope y el mapper *audience resolve*, los tokens de otras apps también llevan
   * `aud=forge-api`: la audiencia sola no basta (10 § Seguridad).
   */
  readonly clients: readonly string[];
  /** Claves de firma; por defecto el JWKS remoto del realm (cacheado por jose). */
  readonly keys?: JWTVerifyGetKey;
  readonly jwksUrl?: string;
}

/** No se han podido obtener las claves de Keycloak: del token no se sabe nada. */
class KeysUnavailable extends Error {}

/** Las claves se han leído y ninguna (o más de una) corresponde al token: el problema es suyo. */
const isUnknownKey = (cause: unknown): boolean =>
  cause instanceof errors.JWKSNoMatchingKey || cause instanceof errors.JWKSMultipleMatchingKeys;

const describe = (cause: unknown): string => {
  if (!(cause instanceof Error)) return String(cause);
  // `fetch` solo dice «fetch failed»: el motivo (ECONNREFUSED, ENOTFOUND…) va en su causa.
  const inner = cause.cause instanceof Error ? `: ${cause.cause.message}` : "";
  return `${cause.message}${inner}`;
};

/**
 * Separa los dos fallos que `jwtVerify` mezcla (D216): todo lo que falle al pedir o leer las claves
 * (red, tiempo agotado, respuesta que no se entiende) es `KeysUnavailable`; lo demás es del token.
 */
const separatingKeyFailures =
  (keys: JWTVerifyGetKey): JWTVerifyGetKey =>
  async (header, token) => {
    const key = await fromPromise(
      async () => keys(header, token),
      (cause) => cause,
    );
    if (key.ok) return key.value;
    if (isUnknownKey(key.error)) throw key.error;
    throw new KeysUnavailable(describe(key.error), { cause: key.error });
  };

const invalidToken: TokenError = { kind: "invalid_token" };

export const keycloakIdentityProvider = (options: KeycloakOptions): IdentityProvider => {
  const keys = separatingKeyFailures(
    options.keys ??
      createRemoteJWKSet(
        new URL(options.jwksUrl ?? `${options.issuer}/protocol/openid-connect/certs`),
      ),
  );
  return {
    async verify(token): Promise<Result<VerifiedIdentity, TokenError>> {
      // jose lanza ante cualquier token no válido (firma, emisor, audiencia, caducidad): en el
      // borde se traduce a `invalid_token` (D128), salvo si lo que falta son las claves (D216).
      const verified = await fromPromise(
        jwtVerify(token, keys, {
          issuer: options.issuer,
          audience: options.audience,
          algorithms: ["RS256", "ES256", "PS256"],
          clockTolerance: 30,
        }),
        (cause): TokenError =>
          cause instanceof KeysUnavailable
            ? { kind: "provider_unavailable", reason: cause.message }
            : invalidToken,
      );
      return andThen(verified, ({ payload }) => {
        if (!isForgeClient(payload, options.clients)) return err(invalidToken);
        const identity = toIdentity(payload, options.audience);
        return identity ? ok(identity) : err(invalidToken);
      });
    },
  };
};
