import { describe, expect, it } from "vitest";
import {
  isForgeClient,
  toIdentity,
} from "../../src/integrations/keycloak/jwt-identity-provider.ts";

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
