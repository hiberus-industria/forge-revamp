// El realm de desarrollo (deploy/keycloak/dev) y el import de producción (deploy/keycloak/forge-clients.json)
// deben declarar los mismos clientes y roles; solo cambian las URLs y el cliente de tests de dev.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const keycloak = resolve(import.meta.dirname, "../../../deploy/keycloak");
type Client = { clientId: string } & Record<string, unknown>;
type RealmFile = {
  clients: Client[];
  clientScopeMappings?: Record<string, { client: string; roles: string[] }[]>;
  roles: unknown;
  users?: { clientRoles?: Record<string, string[]>; realmRoles?: string[] }[];
};
const load = (file: string): RealmFile =>
  JSON.parse(readFileSync(resolve(keycloak, file), "utf8")) as RealmFile;

const prod = load("forge-clients.json");
const dev = load("dev/forge-dev-realm.json");
const withoutUrls = ({ redirectUris: _r, webOrigins: _w, ...rest }: Client) => {
  const { "post.logout.redirect.uris": _p, ...attributes } =
    (rest.attributes as Record<string, string> | undefined) ?? {};
  return { ...rest, attributes };
};
const byId = (clients: Client[]) =>
  Object.fromEntries(
    clients
      .filter((c) => c.clientId !== "forge-dev-tests")
      .map((c) => [c.clientId, withoutUrls(c)]),
  );

describe("realm de Keycloak como código", () => {
  it("dev y producción declaran los mismos clientes y roles", () => {
    expect(byId(dev.clients)).toEqual(byId(prod.clients));
    expect(dev.roles).toEqual(prod.roles);
  });

  it("los clientes que piden tokens llevan la audiencia forge-api y forge-cli usa device flow", () => {
    const clients = Object.fromEntries(prod.clients.map((c) => [c.clientId, c]));
    for (const id of ["forge-web", "forge-cli"]) {
      expect(JSON.stringify(clients[id]?.protocolMappers)).toContain(
        '"included.client.audience":"forge-api"',
      );
    }
    expect(clients["forge-cli"]?.attributes).toMatchObject({
      "oauth2.device.authorization.grant.enabled": "true",
    });
    expect(clients["forge-web"]?.attributes).toMatchObject({
      "pkce.code.challenge.method": "S256",
    });
    expect(clients["forge-api"]?.bearerOnly).toBe(true);
    expect(prod.clients.some((c) => c.clientId === "forge-dev-tests")).toBe(false);
  });

  it("ningún cliente que pide tokens tiene full scope (realm compartido, 10 § Seguridad)", () => {
    // Con full scope y el mapper *audience resolve* del realm, un token de Forge llevaría los roles
    // y la audiencia de todas las apps en las que la persona tiene roles.
    for (const c of [...prod.clients, ...dev.clients].filter((c) => !c.bearerOnly)) {
      expect(c.fullScopeAllowed, c.clientId).toBe(false);
    }
  });

  it("en dev, los clientes que piden tokens tienen en su scope los roles de forge-api", () => {
    const mapped = dev.clientScopeMappings?.["forge-api"] ?? [];
    for (const c of dev.clients.filter((c) => !c.bearerOnly)) {
      expect(mapped.find((m) => m.client === c.clientId)?.roles, c.clientId).toEqual([
        "forge-user",
        "forge-manager",
      ]);
    }
  });

  it("forge-web solo vuelve a rutas exactas de la SPA y forge-cli tiene tope de sesión offline", () => {
    for (const realm of [prod, dev]) {
      const clients = Object.fromEntries(realm.clients.map((c) => [c.clientId, c]));
      const web: Client = clients["forge-web"] ?? { clientId: "forge-web" };
      for (const uri of (web.redirectUris as string[] | undefined) ?? [])
        expect(uri).toMatch(/\/auth\/callback$/);
      const logout = (web.attributes as Record<string, string> | undefined)?.[
        "post.logout.redirect.uris"
      ];
      expect(logout).not.toContain("*");
      expect(logout).not.toBe("+");
      expect(clients["forge-cli"]?.attributes).toMatchObject({
        "client.offline.session.max.lifespan": "7776000",
      });
    }
  });

  it("hay usuarios de prueba con cada rol", () => {
    const roles = (dev.users ?? []).map((u) => u.clientRoles?.["forge-api"] ?? []);
    expect(roles).toContainEqual(["forge-user"]);
    expect(roles).toContainEqual(["forge-user", "forge-manager"]);
  });

  it("los usuarios de prueba tienen los roles por defecto (offline_access para el CLI)", () => {
    // Un usuario importado sin realmRoles no recibe default-roles: Keycloak rechaza el
    // scope offline_access del device flow con «Offline tokens not allowed» (P1.3b2).
    for (const user of dev.users ?? []) {
      expect(user.realmRoles).toContain("default-roles-forge-dev");
    }
  });
});
