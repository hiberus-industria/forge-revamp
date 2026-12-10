// El realm de desarrollo (deploy/keycloak/dev) y el import de producción (deploy/keycloak/forge-clients.json)
// deben declarar los mismos clientes y roles; solo cambian las URLs y el cliente de tests de dev.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const keycloak = resolve(import.meta.dirname, "../../../deploy/keycloak");
type Client = { clientId: string } & Record<string, unknown>;
type RealmFile = {
  clients: Client[];
  roles: unknown;
  users?: { clientRoles?: Record<string, string[]>; realmRoles?: string[] }[];
};
const load = (file: string): RealmFile =>
  JSON.parse(readFileSync(resolve(keycloak, file), "utf8")) as RealmFile;

const prod = load("forge-clients.json");
const dev = load("dev/forge-dev-realm.json");
const withoutUrls = ({ redirectUris: _r, webOrigins: _w, ...rest }: Client) => rest;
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
