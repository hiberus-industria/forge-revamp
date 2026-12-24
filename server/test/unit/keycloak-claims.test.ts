import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { errors, exportJWK, generateKeyPair, type JWTVerifyGetKey, SignJWT } from "jose";
import { afterEach, describe, expect, it } from "vitest";
import {
  isForgeClient,
  keycloakIdentityProvider,
  toIdentity,
} from "../../src/integrations/keycloak/jwt-identity-provider.ts";
import {
  personClaims,
  type SignOptions,
  TEST_AUDIENCE,
  TEST_CLIENTS,
  TEST_ISSUER,
  testTokens,
} from "../support/jwt.ts";

describe("Keycloak → identidad", () => {
  it("toma los roles de cliente de forge-api e ignora los demás", () => {
    const id = toIdentity(
      {
        sub: "abc",
        email: "Ana@Hiberus.com",
        name: "Ana",
        resource_access: {
          "forge-api": { roles: ["forge-user", "forge-manager", "otro"] },
          account: { roles: ["manage-account"] },
        },
      },
      "forge-api",
    );
    expect(id).toEqual({
      subject: "abc",
      email: "ana@hiberus.com",
      name: "Ana",
      roles: ["user", "manager"],
    });
  });

  it("sin roles de forge-api → sin roles", () => {
    const id = toIdentity(
      { sub: "abc", email: "a@b.c", resource_access: { "otra-app": { roles: ["forge-user"] } } },
      "forge-api",
    );
    expect(id?.roles).toEqual([]);
  });

  it("sin email no hay identidad", () => {
    expect(toIdentity({ sub: "abc" }, "forge-api")).toBeNull();
  });

  it("sin name usa preferred_username", () => {
    expect(
      toIdentity({ sub: "a", email: "a@b.c", preferred_username: "ana" }, "forge-api")?.name,
    ).toBe("ana");
  });
});

describe("Keycloak → cliente que pidió el token (azp)", () => {
  const clients = ["forge-cli", "forge-web"];

  it("acepta los clientes de Forge", () => {
    expect(isForgeClient({ azp: "forge-cli" }, clients)).toBe(true);
    expect(isForgeClient({ azp: "forge-web" }, clients)).toBe(true);
  });

  it("rechaza otras apps del realm aunque traigan aud=forge-api", () => {
    expect(isForgeClient({ azp: "sentinel", aud: ["forge-api", "sentinel"] }, clients)).toBe(false);
  });

  it("sin azp no se acepta", () => {
    expect(isForgeClient({ aud: "forge-api" }, clients)).toBe(false);
  });
});

describe("Keycloak → «no vale» o «no puedo comprobarlo» (D216)", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done))));
  });

  const provider = (source: { jwksUrl: string } | { keys: JWTVerifyGetKey }) =>
    keycloakIdentityProvider({
      issuer: TEST_ISSUER,
      audience: TEST_AUDIENCE,
      clients: TEST_CLIENTS,
      ...source,
    });

  /** Un Keycloak que contesta al JWKS con `listener`. */
  const jwks = async (listener: RequestListener) => {
    const server = createServer(listener);
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return provider({
      jwksUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/certs`,
    });
  };
  const replying = (status: number, body: string) =>
    jwks((_, res) => {
      res.writeHead(status, { "Content-Type": "application/json" }).end(body);
    });
  const unavailable = {
    ok: false,
    error: { kind: "provider_unavailable", reason: expect.any(String) },
  };
  const invalid = { ok: false, error: { kind: "invalid_token" } };

  it("sin red → provider_unavailable, con el motivo de la conexión", async () => {
    const { as } = await testTokens();
    // El puerto 1 no lo escucha nadie: la conexión se rechaza.
    const result = await provider({ jwksUrl: "http://127.0.0.1:1/certs" }).verify(await as("ana"));
    expect(result).toEqual(unavailable);
  });

  it.each([
    ["un 503", 503, "{}"],
    ["un 404", 404, "{}"],
    ["algo que no es JSON", 200, "<html>mantenimiento</html>"],
    ["un JSON sin claves", 200, '{"error":"realm"}'],
    ["una clave que no se puede leer", 200, '{"keys":[{"kty":"RSA","kid":"test","alg":"RS256"}]}'],
  ])("Keycloak contesta %s → provider_unavailable", async (_, status, body) => {
    const { as } = await testTokens();
    expect(await (await replying(status, body)).verify(await as("ana"))).toEqual(unavailable);
  });

  it("tiempo agotado al pedir las claves → provider_unavailable", async () => {
    const { as } = await testTokens();
    const keys: JWTVerifyGetKey = async () => {
      throw new errors.JWKSTimeout();
    };
    expect(await provider({ keys }).verify(await as("ana"))).toEqual(unavailable);
  });

  it("clave desconocida → invalid_token: las claves sí se han leído", async () => {
    const { as } = await testTokens();
    const { publicKey } = await generateKeyPair("RS256");
    const other = { ...(await exportJWK(publicKey)), kid: "otra", alg: "RS256" };
    const keycloak = await replying(200, JSON.stringify({ keys: [other] }));
    expect(await keycloak.verify(await as("ana"))).toEqual(invalid);
  });

  it.each<[string, SignOptions]>([
    ["caducado", { expired: true }],
    ["de otro emisor", { issuer: "https://otro/realms/x" }],
    ["de otra audiencia", { audience: "otra-app" }],
    ["de otra app del realm", { azp: "otra-app" }],
  ])("token %s → invalid_token", async (_, opts) => {
    const { identityProvider, sign } = await testTokens();
    expect(await identityProvider.verify(await sign(personClaims("ana"), opts))).toEqual(invalid);
  });

  it("algo que no es un JWT → invalid_token, también sin Keycloak", async () => {
    expect(await provider({ jwksUrl: "http://127.0.0.1:1/certs" }).verify("x.y.z")).toEqual(
      invalid,
    );
  });

  it("cuando Keycloak vuelve, el mismo proveedor acepta el token", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256" };
    let up = false;
    const keycloak = await jwks((_, res) => {
      res.writeHead(up ? 200 : 503).end(JSON.stringify({ keys: [jwk] }));
    });
    const token = await new SignJWT({ azp: TEST_CLIENTS[0], ...personClaims("ana") })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setExpirationTime("5m")
      .sign(privateKey);
    expect(await keycloak.verify(token)).toEqual(unavailable);
    up = true;
    expect((await keycloak.verify(token)).ok).toBe(true);
  });
});
