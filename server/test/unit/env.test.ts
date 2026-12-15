import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { githubConfig } from "../../src/main/github.ts";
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

  it("fecha de lanzamiento (D179): vacía = sin corte; una fecha que no existe no arranca", () => {
    const env = loadEnv({ ...base, FORGE_LAUNCH_DATE: "" });
    expect(env.ok && env.value.FORGE_LAUNCH_DATE).toBeUndefined();
    const set = loadEnv({ ...base, FORGE_LAUNCH_DATE: "2026-12-15" });
    expect(set.ok && set.value.FORGE_LAUNCH_DATE).toBe("2026-12-15");
    expect(loadEnv({ ...base, FORGE_LAUNCH_DATE: "2026-02-30" }).ok).toBe(false);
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

describe("GitHub App (P2.3c)", () => {
  const pem = generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs1", format: "pem" })
    .toString();

  it("vacía = sin GitHub; la organización por defecto es la del área", () => {
    const env = loadEnv({ ...base, FORGE_GITHUB_APP_ID: "", FORGE_GITHUB_APP_PRIVATE_KEY: "" });
    expect(env.ok && env.value.FORGE_GITHUB_ORG).toBe("hiberus-industria");
    expect(env.ok && githubConfig(env.value)).toEqual({ ok: true, value: null });
  });

  it("con id y clave (PEM en una línea con \\n) queda configurada", () => {
    const env = loadEnv({
      ...base,
      FORGE_GITHUB_APP_ID: "123456",
      FORGE_GITHUB_APP_PRIVATE_KEY: pem.replace(/\n/g, "\\n"),
    });
    expect(env.ok && githubConfig(env.value)).toMatchObject({
      ok: true,
      value: { appId: "123456", org: "hiberus-industria" },
    });
  });

  it("una clave que no se puede leer o un id no numérico no arrancan", () => {
    const bad = loadEnv({ ...base, FORGE_GITHUB_APP_ID: "1", FORGE_GITHUB_APP_PRIVATE_KEY: "x" });
    expect(bad.ok && githubConfig(bad.value).ok).toBe(false);
    expect(loadEnv({ ...base, FORGE_GITHUB_APP_ID: "abc" }).ok).toBe(false);
  });
});
