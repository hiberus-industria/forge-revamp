// ACL de Keycloak: traduce los claims de un access token a la identidad del dominio (04-acl § Keycloak).
import { createRemoteJWKSet, type JWTPayload, type JWTVerifyGetKey, jwtVerify } from "jose";
import { z } from "zod";
import type { IdentityProvider, Role, VerifiedIdentity } from "../../modules/identity/index.ts";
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

export const keycloakIdentityProvider = (options: KeycloakOptions): IdentityProvider => {
  const keys =
    options.keys ??
    createRemoteJWKSet(
      new URL(options.jwksUrl ?? `${options.issuer}/protocol/openid-connect/certs`),
    );
  return {
    async verify(token): Promise<Result<VerifiedIdentity, "invalid_token">> {
      // jose lanza ante cualquier token no válido (firma, emisor, audiencia, caducidad): en el
      // borde se traduce a `invalid_token` (D128).
      const verified = await fromPromise(
        jwtVerify(token, keys, {
          issuer: options.issuer,
          audience: options.audience,
          algorithms: ["RS256", "ES256", "PS256"],
          clockTolerance: 30,
        }),
        () => "invalid_token" as const,
      );
      return andThen(verified, ({ payload }) => {
        if (!isForgeClient(payload, options.clients)) return err("invalid_token" as const);
        const identity = toIdentity(payload, options.audience);
        return identity ? ok(identity) : err("invalid_token" as const);
      });
    },
  };
};
