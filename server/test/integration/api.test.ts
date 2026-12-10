// Aceptación de P1.2: un JWT de prueba crea la persona y GET /v1/me la devuelve; sin token → 401.
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keycloakIdentityProvider } from "../../src/integrations/keycloak/jwt-identity-provider.ts";
import { buildApp } from "../../src/main/app.ts";
import { createIdentityModule } from "../../src/modules/identity/index.ts";
import { createUsageModule } from "../../src/modules/usage/index.ts";
import { postgresAuditRecorder } from "../../src/shared/audit/postgres.ts";
import {
  checkServerVersion,
  createDatabase,
  runMigrations,
  waitForSchema,
} from "../../src/shared/db/client.ts";
import { systemClock } from "../../src/shared/kernel/index.ts";
import { createLogger } from "../../src/shared/logging/logger.ts";
import { emptyDistributionModule } from "../support/fake-release.ts";
import { startPostgres } from "./postgres.ts";

const ISSUER = "https://keycloak.test/realms/hiberus";
const AUDIENCE = "forge-api";

let container: StartedPostgreSqlContainer;
let pool: pg.Pool;
let app: ReturnType<typeof buildApp>;
let sign: (
  claims: JWTPayload,
  opts?: { issuer?: string; audience?: string; expired?: boolean },
) => Promise<string>;

beforeAll(async () => {
  ({ container, pool } = await startPostgres());
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256" };
  sign = (claims, opts = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuer(opts.issuer ?? ISSUER)
      .setAudience(opts.audience ?? AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(opts.expired ? Math.floor(Date.now() / 1000) - 3600 : "5m")
      .sign(privateKey);
  const db = createDatabase(pool);
  const audit = postgresAuditRecorder(db, systemClock);
  const identity = createIdentityModule({
    db,
    audit,
    clock: systemClock,
    minCliVersion: "0.0.0",
    identityProvider: keycloakIdentityProvider({
      issuer: ISSUER,
      audience: AUDIENCE,
      keys: createLocalJWKSet({ keys: [jwk] }),
    }),
  });
  const usage = createUsageModule({ db, devices: identity.devices, audit, clock: systemClock });
  app = buildApp({
    logger: createLogger("forge-api", "silent"),
    cliConfig: { issuer: ISSUER, clientId: "forge-cli" },
    identity,
    usage,
    distribution: emptyDistributionModule(),
  });
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await container?.stop();
});

const ana = (extra: JWTPayload = {}): JWTPayload => ({
  sub: "kc-ana",
  email: "ana@hiberus.com",
  name: "Ana",
  resource_access: { [AUDIENCE]: { roles: ["forge-user"] } },
  ...extra,
});

type MeBody = { id: string; email: string; name: string; roles: string[] };
type ProblemBody = { status: number; title: string };
const json = async <T>(res: Response): Promise<T> => (await res.json()) as T;

const me = async (token?: string) =>
  app.request("/v1/me", token ? { headers: { Authorization: `Bearer ${token}` } } : {});

describe("API base", () => {
  it("GET /healthz responde sin token", async () => {
    const res = await app.request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("GET /v1/cli/config responde sin token con el issuer de la API y el cliente del CLI", async () => {
    const res = await app.request("/v1/cli/config");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ issuer: ISSUER, clientId: "forge-cli" });
  });

  it("sin token → 401 problem+json", async () => {
    const res = await me();
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
    expect(res.headers.get("www-authenticate")).toContain("Bearer");
    expect((await json<ProblemBody>(res)).status).toBe(401);
  });

  it.each([
    ["otro emisor", { issuer: "https://otro/realms/x" }],
    ["otra audiencia", { audience: "otra-app" }],
    ["caducado", { expired: true }],
  ])("token con %s → 401", async (_, opts) => {
    expect((await me(await sign(ana(), opts))).status).toBe(401);
  });

  it("token firmado con otra clave → 401", async () => {
    const { privateKey } = await generateKeyPair("RS256");
    const forged = await new SignJWT(ana())
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setExpirationTime("5m")
      .sign(privateKey);
    expect((await me(forged)).status).toBe(401);
  });

  it("un JWT de prueba crea la persona en el primer acceso y GET /v1/me la devuelve", async () => {
    const res = await me(await sign(ana()));
    expect(res.status).toBe(200);
    const body = await json<MeBody>(res);
    expect(body).toMatchObject({ email: "ana@hiberus.com", name: "Ana", roles: ["forge-user"] });

    const { rows } = await pool.query(
      "SELECT id, keycloak_sub, email FROM identity.persons WHERE keycloak_sub = $1",
      ["kc-ana"],
    );
    expect(rows).toEqual([{ id: body.id, keycloak_sub: "kc-ana", email: "ana@hiberus.com" }]);

    const again = await json<MeBody>(await me(await sign(ana({ name: "Ana B." }))));
    expect(again).toMatchObject({ id: body.id, name: "Ana B." });
  });

  it("dos primeras peticiones a la vez crean una sola persona", async () => {
    const token = await sign(ana({ sub: "kc-luis", email: "luis@hiberus.com" }));
    const [a, b] = await Promise.all([me(token), me(token)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM identity.persons WHERE keycloak_sub = 'kc-luis'",
    );
    expect(rows[0].n).toBe(1);
  });

  it("devuelve el rol de manager", async () => {
    const token = await sign(
      ana({
        sub: "kc-marta",
        email: "marta@hiberus.com",
        resource_access: { [AUDIENCE]: { roles: ["forge-user", "forge-manager"] } },
      }),
    );
    expect((await json<MeBody>(await me(token))).roles).toEqual(["forge-user", "forge-manager"]);
  });

  it("token válido sin roles de Forge → 403 y no crea persona", async () => {
    const res = await me(await sign(ana({ sub: "kc-nadie", resource_access: {} })));
    expect(res.status).toBe(403);
    const { rows } = await pool.query(
      "SELECT 1 FROM identity.persons WHERE keycloak_sub = 'kc-nadie'",
    );
    expect(rows).toHaveLength(0);
  });

  it("persona desactivada → 403", async () => {
    await pool.query(
      "UPDATE identity.persons SET deactivated_at = now() WHERE keycloak_sub = 'kc-ana'",
    );
    expect((await me(await sign(ana()))).status).toBe(403);
  });
});

describe("Base de datos", () => {
  it("las migraciones son repetibles y concurrentes (bloqueo advisory)", async () => {
    await Promise.all([runMigrations(pool), runMigrations(pool)]);
    expect((await waitForSchema(pool, { timeoutMs: 1000 })).ok).toBe(true);
  });

  it("acepta el Postgres mínimo (15)", async () => {
    const version = await checkServerVersion(pool);
    expect(version.ok && version.value).toBeGreaterThanOrEqual(150000);
  });

  it("la sesión trabaja en UTC", async () => {
    const { rows } = await pool.query("SHOW TimeZone");
    expect(rows[0].TimeZone).toBe("UTC");
  });

  it("audit.record solo añade filas", async () => {
    const audit = postgresAuditRecorder(createDatabase(pool), systemClock);
    await audit.record({
      actorPersonId: null,
      action: "test.do",
      entityType: "thing",
      entityId: "1",
      payload: { a: 1 },
    });
    const { rows } = await pool.query("SELECT action, payload FROM shared.audit_log");
    expect(rows).toEqual([{ action: "test.do", payload: { a: 1 } }]);
  });
});
