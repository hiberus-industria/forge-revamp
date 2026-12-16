// Aceptación de P1.2: un JWT de prueba crea la persona y GET /v1/me la devuelve; sin token → 401.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keycloakIdentityProvider } from "../../src/integrations/keycloak/jwt-identity-provider.ts";
import { buildApp } from "../../src/main/app.ts";
import { createIdentityModule } from "../../src/modules/identity/index.ts";
import { createReportingModule } from "../../src/modules/reporting/index.ts";
import { createUsageModule } from "../../src/modules/usage/index.ts";
import { postgresAuditRecorder } from "../../src/shared/audit/postgres.ts";
import {
  checkServerVersion,
  createDatabase,
  runMigrations,
  waitForSchema,
} from "../../src/shared/db/client.ts";
import { systemClock, workCalendar } from "../../src/shared/kernel/index.ts";
import { createLogger } from "../../src/shared/logging/logger.ts";
import { testCatalogModule } from "../support/catalog.ts";
import { emptyDistributionModule } from "../support/fake-release.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";
import { testPricingModule } from "../support/pricing.ts";
import { testTimesheetsModule } from "../support/timesheets.ts";

const ISSUER = "https://keycloak.test/realms/hiberus";
const AUDIENCE = "forge-api";

let testDb: TestDb | undefined;
let pool: pg.Pool;
let app: ReturnType<typeof buildApp>;
/** La misma API sirviendo una SPA compilada (`FORGE_WEB_DIR`). */
let spaApp: ReturnType<typeof buildApp>;
const INDEX_HTML = '<!doctype html><html lang="es"><body><div id="root"></div></body></html>';
let sign: (
  claims: JWTPayload,
  opts?: { issuer?: string; audience?: string; expired?: boolean },
) => Promise<string>;

beforeAll(async () => {
  testDb = await startTestDb();
  pool = testDb.pool;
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
    calendar: workCalendar([]),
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
  const deps = {
    logger: createLogger("forge-api", "silent"),
    cliConfig: { issuer: ISSUER, clientId: "forge-cli" },
    webConfig: { issuer: ISSUER, clientId: "forge-web" },
    identity,
    usage,
    pricing: testPricingModule({ db, audit }),
    reporting: createReportingModule({
      db,
      calendar: workCalendar([]),
      clock: systemClock,
      personExists: identity.personExists,
      pendingDays: async () => ({ unconfirmed: [], rejected: [] }),
    }),
    catalog: testCatalogModule({ db, audit }),
    timesheets: testTimesheetsModule({ db, audit }).timesheets,
    distribution: emptyDistributionModule(),
  };
  app = buildApp({ ...deps, spa: null });
  const root = mkdtempSync(join(tmpdir(), "forge-spa-"));
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "index.html"), INDEX_HTML);
  writeFileSync(join(root, "assets", "index-abc123.js"), "console.log('forge')");
  writeFileSync(join(root, "favicon.svg"), "<svg/>");
  spaApp = buildApp({ ...deps, spa: { root, indexHtml: INDEX_HTML } });
}, 180_000);

afterAll(async () => {
  await stopTestDb(testDb);
});

const ana = (extra: JWTPayload = {}): JWTPayload => ({
  sub: "kc-ana",
  email: "ana@hiberus.com",
  name: "Ana",
  resource_access: { [AUDIENCE]: { roles: ["forge-user"] } },
  ...extra,
});

type MeBody = {
  id: string;
  email: string;
  name: string;
  roles: string[];
  counters: Record<string, number>;
};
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

  it("GET /v1/web/config responde sin token con el issuer de la API y el cliente de la SPA", async () => {
    const res = await app.request("/v1/web/config");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ issuer: ISSUER, clientId: "forge-web" });
  });

  it("todas las respuestas llevan la CSP y las cabeceras de seguridad (10 § Seguridad)", async () => {
    for (const res of [await app.request("/healthz"), await me()]) {
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("connect-src 'self' https://keycloak.test;");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toContain("unsafe-inline");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("referrer-policy")).toBe("same-origin");
    }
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
    const token = await sign(ana({ sub: "kc-baja", email: "baja@hiberus.com" }));
    expect((await me(token)).status).toBe(200);
    await pool.query(
      "UPDATE identity.persons SET deactivated_at = now() WHERE keycloak_sub = 'kc-baja'",
    );
    expect((await me(token)).status).toBe(403);
  });
});

describe("Contadores del menú (D95)", () => {
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  const as = (sub: string, roles: string[]) =>
    sign(ana({ sub, email: `${sub}@hiberus.com`, resource_access: { [AUDIENCE]: { roles } } }));
  const call = async (token: string, method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const register = async (token: string, machine: string) => {
    const res = await call(token, "POST", "/v1/devices", {
      deviceId: null,
      label: machine,
      os: "linux",
      arch: "amd64",
      machineHash: sha(machine),
    });
    return (await json<{ id: string }>(res)).id;
  };
  const heartbeat = async (token: string, deviceId: string, state: "ok" | "paused") =>
    call(token, "POST", "/v1/devices/heartbeat", {
      deviceId,
      cliVersion: "0.1.2",
      collectors: [
        {
          toolKind: "claude_code",
          detected: true,
          harnessVersion: "2.1.341",
          testedRange: null,
          state,
          reason: state === "paused" ? "schema_changed" : null,
          since: null,
          malformed: {},
          lastEventAt: null,
        },
      ],
      discardedChannels: [],
      doctor: null,
    });
  const counters = async (token: string) => (await json<MeBody>(await me(token))).counters;

  it("sin dispositivos con problemas, todo a 0 y sin los contadores de manager", async () => {
    const token = await as("kc-carla", ["forge-user"]);
    await heartbeat(token, await register(token, "carla-ok"), "ok");
    expect(await counters(token)).toEqual({ timesheet: 0, settings: 0 });
  });

  it("Ajustes cuenta los dispositivos sin conexión (sin otro suyo conectado, D172) o en pausa", async () => {
    const token = await as("kc-dani", ["forge-user"]);
    const paused = await register(token, "dani-paused");
    await heartbeat(token, paused, "paused");
    const offline = await register(token, "dani-offline");
    await heartbeat(token, offline, "ok");
    await pool.query(
      "UPDATE identity.device_status SET at = now() - interval '10 days' WHERE device_id = $1",
      [offline],
    );
    // El otro dispositivo de la persona sí se conecta: el que no, no es un problema.
    expect(await counters(token)).toEqual({ timesheet: 0, settings: 1 });
    const res = await call(token, "GET", "/v1/me/devices");
    const items = (await json<{ items: { id: string; connection: string }[] }>(res)).items;
    expect(items.find((d) => d.id === offline)?.connection).toBe("covered");

    // Sin el otro, cuenta el que no se conecta.
    await call(token, "DELETE", `/v1/me/devices/${paused}`);
    expect((await counters(token)).settings).toBe(1);
  });

  it("un manager ve Catálogo y Salud; Salud cuenta los dispositivos de todo el equipo", async () => {
    // Otra persona del equipo con su único dispositivo sin conexión.
    const fede = await as("kc-fede", ["forge-user"]);
    const offline = await register(fede, "fede-offline");
    await heartbeat(fede, offline, "ok");
    await pool.query(
      "UPDATE identity.device_status SET at = now() - interval '10 days' WHERE device_id = $1",
      [offline],
    );
    const token = await as("kc-elena", ["forge-user", "forge-manager"]);
    const got = await counters(token);
    expect(got).toMatchObject({ timesheet: 0, settings: 0, catalog: 0 });
    // El de fede sin conexión (y, sin worker, los barridos que deben correr siempre, D171).
    expect(got.health).toBeGreaterThanOrEqual(1);
  });
});

describe("Primeros pasos (D168, D169)", () => {
  const sha = (v: string) => createHash("sha256").update(v).digest("hex");
  const as = (sub: string) =>
    sign(
      ana({
        sub,
        email: `${sub}@hiberus.com`,
        resource_access: { [AUDIENCE]: { roles: ["forge-user"] } },
      }),
    );
  const call = async (token: string, method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  type Onboarding = {
    steps: { intro: boolean; install: boolean; redmine: boolean; month: boolean };
    pending: number;
    dismissed: boolean;
  };
  const onboarding = async (token: string) =>
    (await json<MeBody & { onboarding: Onboarding }>(await me(token))).onboarding;
  const register = async (token: string, machine: string) =>
    (
      await json<{ id: string }>(
        await call(token, "POST", "/v1/devices", {
          deviceId: null,
          label: machine,
          os: "linux",
          arch: "amd64",
          machineHash: sha(machine),
        }),
      )
    ).id;
  const heartbeat = (token: string, deviceId: string, backfill?: unknown) =>
    call(token, "POST", "/v1/devices/heartbeat", {
      deviceId,
      cliVersion: "0.9.0",
      collectors: [],
      discardedChannels: [],
      doctor: null,
      ...(backfill === undefined ? {} : { backfill }),
    });

  it("sin dispositivos falta todo menos Redmine (servidor sin gestor) y no está pospuesto", async () => {
    const token = await as("kc-onb-nuria");
    expect(await onboarding(token)).toEqual({
      steps: { intro: false, install: false, redmine: true, month: false },
      pending: 3,
      dismissed: false,
    });
  });

  it("el primer heartbeat completa la instalación (y «Antes de empezar»); la recuperación, al terminar", async () => {
    const token = await as("kc-onb-oscar");
    const device = await register(token, "oscar-1");
    // Registrado pero sin heartbeat: aún no está instalado.
    expect((await onboarding(token)).steps.install).toBe(false);

    // Un CLI anterior a D168 no manda backfill: instalado, mes sin terminar.
    expect((await heartbeat(token, device)).status).toBe(200);
    expect(await onboarding(token)).toMatchObject({
      steps: { intro: true, install: true, month: false },
      pending: 1,
    });

    expect((await heartbeat(token, device, { since: "2026-12-01", doneAt: null })).status).toBe(
      200,
    );
    expect((await onboarding(token)).steps.month).toBe(false);
    const devices = await json<{ items: { status: { backfill: unknown } }[] }>(
      await call(token, "GET", "/v1/me/devices"),
    );
    expect(devices.items[0]?.status.backfill).toEqual({ since: "2026-12-01", doneAt: null });

    await heartbeat(token, device, { since: "2026-12-01", doneAt: "2026-12-15T09:30:00Z" });
    expect(await onboarding(token)).toMatchObject({ steps: { month: true }, pending: 0 });
  });

  it("un backfill mal formado → 400", async () => {
    const token = await as("kc-onb-pilar");
    const device = await register(token, "pilar-1");
    expect((await heartbeat(token, device, { since: "diciembre", doneAt: null })).status).toBe(400);
  });

  it("PATCH /v1/me/onboarding marca «Antes de empezar» y «Terminar más tarde» sin deshacerlos", async () => {
    const token = await as("kc-onb-quique");
    const intro = await call(token, "PATCH", "/v1/me/onboarding", { intro: true });
    expect(intro.status).toBe(200);
    expect(await json<Onboarding>(intro)).toMatchObject({
      steps: { intro: true },
      dismissed: false,
    });

    await call(token, "PATCH", "/v1/me/onboarding", { dismissed: true });
    const { rows } = await pool.query<{ at: Date }>(
      "SELECT onboarding_dismissed_at AS at FROM identity.persons WHERE keycloak_sub = 'kc-onb-quique'",
    );
    await call(token, "PATCH", "/v1/me/onboarding", { dismissed: true });
    const again = await pool.query<{ at: Date }>(
      "SELECT onboarding_dismissed_at AS at FROM identity.persons WHERE keycloak_sub = 'kc-onb-quique'",
    );
    expect(again.rows[0]?.at).toEqual(rows[0]?.at);
    expect(await onboarding(token)).toMatchObject({
      steps: { intro: true, install: false },
      pending: 2,
      dismissed: true,
    });

    expect((await call(token, "PATCH", "/v1/me/onboarding", { dismissed: false })).status).toBe(
      400,
    );
    expect((await call(token, "PATCH", "/v1/me/onboarding", { other: true })).status).toBe(400);
  });
});

describe("SPA servida por la API (P2.1a)", () => {
  it("una ruta de la SPA responde con index.html sin caché y con la CSP", async () => {
    for (const path of ["/", "/timesheet", "/work-items/42"]) {
      const res = await spaApp.request(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("cache-control")).toBe("no-cache");
      expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
      expect(await res.text()).toBe(INDEX_HTML);
    }
  });

  it("los assets con hash se sirven como inmutables", async () => {
    const res = await spaApp.request("/assets/index-abc123.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(await res.text()).toBe("console.log('forge')");
  });

  it("un asset que no existe es 404, no index.html", async () => {
    expect((await spaApp.request("/assets/no-existe.js")).status).toBe(404);
    expect((await spaApp.request("/no-existe.png")).status).toBe(404);
  });

  it("los ficheros de public/ se sirven tal cual", async () => {
    const res = await spaApp.request("/favicon.svg");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<svg/>");
  });

  it("la API sigue respondiendo como API: /v1 nunca devuelve index.html", async () => {
    const res = await spaApp.request("/v1/no-existe");
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
    expect((await spaApp.request("/healthz")).status).toBe(200);
  });

  it("sin SPA compilada, forge-api no sirve index.html", async () => {
    expect((await app.request("/timesheet")).status).toBe(404);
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
    const { rows } = await pool.query(
      "SELECT action, payload FROM shared.audit_log WHERE action = 'test.do'",
    );
    expect(rows).toEqual([{ action: "test.do", payload: { a: 1 } }]);
  });
});
