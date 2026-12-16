// Tokens de Keycloak para los tests: una clave RS256 por fichero y el proveedor de identidad real
// (`keycloakIdentityProvider`) validando contra ella.
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { keycloakIdentityProvider } from "../../src/integrations/keycloak/jwt-identity-provider.ts";
import type { IdentityProvider } from "../../src/modules/identity/index.ts";

export const TEST_ISSUER = "https://keycloak.test/realms/hiberus";
export const TEST_AUDIENCE = "forge-api";

export interface SignOptions {
  readonly issuer?: string;
  readonly audience?: string;
  /** Caducado hace una hora. */
  readonly expired?: boolean;
}

export interface PersonClaims {
  readonly manager?: boolean;
  /** Roles exactos (sustituye a `manager`). */
  readonly roles?: readonly string[];
  readonly email?: string;
  readonly name?: string;
}

export interface TestTokens {
  readonly identityProvider: IdentityProvider;
  /** Firma unos claims tal cual. */
  sign(claims: JWTPayload, opts?: SignOptions): Promise<string>;
  /** Token de una persona de Forge: `sub`, email `<sub>@hiberus.com` y rol forge-user (o manager). */
  as(sub: string, claims?: PersonClaims): Promise<string>;
}

export const personClaims = (sub: string, claims: PersonClaims = {}): JWTPayload => ({
  sub,
  email: claims.email ?? `${sub}@hiberus.com`,
  name: claims.name ?? sub,
  resource_access: {
    [TEST_AUDIENCE]: {
      roles: claims.roles ?? (claims.manager ? ["forge-user", "forge-manager"] : ["forge-user"]),
    },
  },
});

export const testTokens = async (): Promise<TestTokens> => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256" };
  const sign = (claims: JWTPayload, opts: SignOptions = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuer(opts.issuer ?? TEST_ISSUER)
      .setAudience(opts.audience ?? TEST_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(opts.expired ? Math.floor(Date.now() / 1000) - 3600 : "10m")
      .sign(privateKey);
  return {
    identityProvider: keycloakIdentityProvider({
      issuer: TEST_ISSUER,
      audience: TEST_AUDIENCE,
      keys: createLocalJWKSet({ keys: [jwk] }),
    }),
    sign,
    as: (sub, claims) => sign(personClaims(sub, claims)),
  };
};
