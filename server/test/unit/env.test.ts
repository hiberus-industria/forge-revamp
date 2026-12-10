import { describe, expect, it } from "vitest";
import { describeStartupError } from "../../src/main/run-service.ts";
import { loadEnv, RELEASE_PUBLIC_KEY } from "../../src/shared/config/env.ts";

const base = {
  DATABASE_URL: "postgres://x",
  KEYCLOAK_ISSUER: "https://kc/realms/r",
};

describe("loadEnv", () => {
  it("aplica los valores por defecto", () => {
    const env = loadEnv(base);
    expect(env.ok && env.value).toMatchObject({
      PORT: 8080,
      KEYCLOAK_AUDIENCE: "forge-api",
      KEYCLOAK_CLI_CLIENT_ID: "forge-cli",
    });
  });

  it("arranca con un compose anterior, sin las variables de la distribución (D126)", () => {
    const env = loadEnv(base);
    expect(env.ok && env.value.FORGE_RELEASE_PUBLIC_KEY).toBe(RELEASE_PUBLIC_KEY);
    expect(env.ok && env.value.FORGE_CLI_RELEASES_REPO).toBe("hiberus-industria/forge-revamp");
    expect(loadEnv({ ...base, FORGE_RELEASE_PUBLIC_KEY: "corta" }).ok).toBe(false);
  });

  it("una variable vacía del compose (KEYCLOAK_JWKS_URL) cuenta como no definida", () => {
    const env = loadEnv({ ...base, KEYCLOAK_JWKS_URL: "" });
    expect(env.ok && env.value.KEYCLOAK_JWKS_URL).toBeUndefined();
  });

  it("devuelve todos los problemas como error, sin lanzar", () => {
    const env = loadEnv({ KEYCLOAK_ISSUER: "no-es-url", PORT: "-1" });
    expect(env.ok).toBe(false);
    if (env.ok) return;
    expect(env.error.kind).toBe("invalid_config");
    expect(env.error.issues.map((i) => i.split(":")[0])).toEqual([
      "DATABASE_URL",
      "KEYCLOAK_ISSUER",
      "PORT",
    ]);
    expect(describeStartupError(env.error)).toMatch(/^Configuración no válida: DATABASE_URL/);
  });
});
