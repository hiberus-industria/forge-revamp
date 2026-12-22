// Siembra de los e2e (P2.4b, P2.4c) en el entorno local de `make dev`. El catálogo (proyecto,
// tareas de Redmine, repositorio e issues) va por SQL, porque en local no hay GitHub ni Redmine; los
// usos entran por la API de ingesta con un dispositivo de la persona, para que la imputación y la
// valoración corran de verdad en el worker. Antes, borra todo lo de la persona de prueba.
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";

export const API = process.env.FORGE_E2E_API ?? "http://localhost:3000";
export const USER = { username: "marta", password: "forge", email: "marta@forge.test" } as const;
/** Persona sin rol de manager en el realm de desarrollo. */
export const NON_MANAGER = { username: "ana", password: "forge", email: "ana@forge.test" } as const;

const databaseUrl = (): string => {
  const url = process.env.FORGE_E2E_DATABASE_URL;
  if (!url) throw new Error("Falta FORGE_E2E_DATABASE_URL (ver web/e2e/README.md)");
  return url;
};

/** Ids fijos del catálogo de prueba: la siembra se puede repetir. */
export const CATALOG = {
  internalClient: "01938000-0000-7000-8000-000000000100",
  project: "0193e2e0-0000-7000-8000-000000000001",
  login: { id: "0193e2e0-0000-7000-8000-000000000011", number: "94902", name: "Login e2e" },
  reports: { id: "0193e2e0-0000-7000-8000-000000000012", number: "94903", name: "Informes e2e" },
  repository: {
    id: "0193e2e0-0000-7000-8000-000000000021",
    canonical: "github.com/hiberus/forge-e2e",
  },
  issueWithTask: { id: "0193e2e0-0000-7000-8000-000000000031", number: 956 },
  issueClosedTask: { id: "0193e2e0-0000-7000-8000-000000000032", number: 957 },
} as const;

/** Usuario de Redmine de la persona de prueba en `project_members` (le asigna «Informes e2e»). */
const REDMINE_USER = "e2e-marta";

export const token = async (
  user: { username: string; password: string } = USER,
): Promise<string> => {
  const config = (await (await fetch(`${API}/v1/web/config`)).json()) as { issuer: string };
  const res = await fetch(`${config.issuer}/protocol/openid-connect/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "password",
      client_id: "forge-dev-tests",
      username: user.username,
      password: user.password,
    }),
  });
  if (!res.ok) throw new Error(`Keycloak: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { access_token: string }).access_token;
};

export const api = async (
  path: string,
  init: RequestInit & { token: string },
): Promise<unknown> => {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${init.token}`, "content-type": "application/json" },
  });
  if (!res.ok)
    throw new Error(`${init.method ?? "GET"} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
};

/** Borra todo lo de la persona de prueba (solo en el entorno local). */
const reset = async (db: pg.Client, personId: string) => {
  const events = "SELECT id FROM usage.usage_events WHERE person_id = $1";
  await db.query("BEGIN");
  for (const statement of [
    `DELETE FROM attribution.manual_assignments WHERE usage_event_id IN (${events})`,
    `DELETE FROM attribution.attributions WHERE usage_event_id IN (${events})`,
    `DELETE FROM valuation.pending_valuations WHERE usage_event_id IN (${events})`,
    `DELETE FROM valuation.valuations WHERE usage_event_id IN (${events})`,
    "DELETE FROM usage.usage_events WHERE person_id = $1",
    "DELETE FROM attribution.confirmed_days WHERE person_id = $1",
    "DELETE FROM attribution.active_contexts WHERE person_id = $1",
    "DELETE FROM timesheets.time_entry_exports WHERE person_id = $1",
    "DELETE FROM timesheets.timesheet_lines WHERE person_id = $1",
    "DELETE FROM timesheets.daily_timesheets WHERE person_id = $1",
    "DELETE FROM identity.credentials WHERE person_id = $1",
    "UPDATE identity.devices SET revoked_at = now() WHERE person_id = $1 AND revoked_at IS NULL",
    "UPDATE identity.persons SET onboarding_intro_at = NULL, onboarding_dismissed_at = NULL WHERE id = $1",
  ]) {
    await db.query(statement, [personId]);
  }
  await db.query("COMMIT");
};

const seedCatalog = async (db: pg.Client, personId: string) => {
  const c = CATALOG;
  // En una base recién creada solo está el tipo de hoy, arrastrado, y la valoración pide uno
  // publicado (D141): sin este, nada se valoraría hasta la foto de precios de la tarde.
  await db.query(
    `INSERT INTO pricing.fx_rates (date, usd_eur, source)
     SELECT current_date - 7, usd_eur, 'published' FROM pricing.fx_rates
     WHERE NOT EXISTS (SELECT 1 FROM pricing.fx_rates WHERE source = 'published')
     ORDER BY date DESC LIMIT 1`,
  );
  await db.query(
    `INSERT INTO catalog.projects (id, client_id, name) VALUES ($1, $2, 'Forge e2e')
     ON CONFLICT (id) DO NOTHING`,
    [c.project, c.internalClient],
  );
  for (const [code, assignee] of [
    [c.login, null],
    [c.reports, REDMINE_USER],
  ] as const) {
    await db.query(
      `INSERT INTO catalog.charge_codes (id, project_id, name, status, assignee_external_user, synced_at)
       VALUES ($1, $2, $3, 'open', $4, now())
       ON CONFLICT (id) DO UPDATE SET status = 'open', deleted_at = NULL`,
      [code.id, c.project, code.name, assignee],
    );
    await db.query(
      `INSERT INTO catalog.external_refs (id, entity_type, entity_id, system, kind, external_id)
       VALUES ($1, 'charge_code', $2, 'redmine', 'issue', $3)
       ON CONFLICT (system, kind, external_id) DO NOTHING`,
      [randomUUID(), code.id, code.number],
    );
  }
  await db.query(
    `INSERT INTO catalog.project_members (project_id, external_user, person_id, synced_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (project_id, external_user) DO UPDATE SET person_id = EXCLUDED.person_id`,
    [c.project, REDMINE_USER, personId],
  );
  await db.query(
    `INSERT INTO catalog.repositories (id, canonical) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
    [c.repository.id, c.repository.canonical],
  );
  await db.query(
    `INSERT INTO catalog.work_items (id, repository_id, number, title, state, charge_code_id, charge_code_error, updated_at)
     VALUES ($1, $3, $4, 'Pantalla de login', 'open', $5, NULL, now()),
            ($2, $3, $6, 'Informes de uso', 'open', NULL, 'closed', now())
     ON CONFLICT (id) DO UPDATE SET charge_code_id = EXCLUDED.charge_code_id,
                                    charge_code_error = EXCLUDED.charge_code_error`,
    [
      c.issueWithTask.id,
      c.issueClosedTask.id,
      c.repository.id,
      c.issueWithTask.number,
      c.login.id,
      c.issueClosedTask.number,
    ],
  );
};

/** Un uso de Claude Code con el contrato `forge.usage.v1` (contracts/examples). */
export const event = (deviceId: string, at: Date, branch: string) => ({
  schema: "forge.usage.v1",
  eventId: `sha256:${createHash("sha256").update(randomUUID()).digest("hex")}`,
  occurredAt: at.toISOString(),
  deviceId,
  tool: { kind: "claude_code", version: "2.1.341" },
  parserRev: 1,
  session: {
    externalId: `e2e-${branch}-${at.toISOString().slice(0, 10)}`,
    parentExternalId: null,
    title: null,
  },
  provider: { raw: "anthropic" },
  model: { raw: "claude-sonnet-5-5" },
  tokens: {
    input: 1200,
    output: 830,
    cacheRead: 54000,
    cacheWrite5m: 0,
    cacheWrite1h: 2100,
    reasoning: 0,
  },
  speed: "standard",
  reported: { costUsd: 0.05, credits: null },
  context: {
    repo: CATALOG.repository.canonical,
    branch,
    path: "~/dev/forge-e2e",
    pathKind: "posix",
  },
  durationMs: 4210,
  initiator: "user",
  effort: "high",
  contextLimit: null,
  estimated: false,
});

/** Una hora de un día en Madrid (en invierno, UTC+1). */
const madrid = (day: string, time: string): Date => new Date(`${day}T${time}:00+01:00`);

export interface Seeded {
  readonly yesterday: string;
  readonly today: string;
}

export const madridDay = (instant: Date): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(instant);

/**
 * Ayer: un uso en la rama de la issue con tarea, uno en la de la issue con tarea cerrada y dos en
 * `main` (lo más reciente del día). Hoy: un uso en `main`.
 */
/**
 * Deja a la persona de prueba como recién llegada: sin usos, horas, clave ni dispositivos, con
 * Primeros pasos sin empezar y el catálogo de prueba sembrado. Devuelve su token.
 */
export const prepare = async (
  user: { username: string; password: string } = USER,
): Promise<string> => {
  const accessToken = await token(user);
  const me = (await api("/v1/me", { token: accessToken })) as { id: string };
  const db = new pg.Client({ connectionString: databaseUrl() });
  await db.connect();
  try {
    await reset(db, me.id);
    // El catálogo es común; sus tareas se asignan en Redmine a la persona de prueba principal.
    if (user.username === USER.username) await seedCatalog(db, me.id);
  } finally {
    await db.end();
  }
  return accessToken;
};

/** Ejecuta consultas contra la BD local (siembra y espera de los barridos del worker). */
export const withDb = async <T>(run: (db: pg.Client) => Promise<T>): Promise<T> => {
  const db = new pg.Client({ connectionString: databaseUrl() });
  await db.connect();
  try {
    return await run(db);
  } finally {
    await db.end();
  }
};

/** Da de alta un dispositivo de la persona, como `forge login`. */
export const registerDevice = async (
  accessToken: string,
  label = "Equipo e2e",
): Promise<string> => {
  const device = (await api("/v1/devices", {
    token: accessToken,
    method: "POST",
    body: JSON.stringify({
      label,
      os: "linux",
      arch: "x64",
      machineHash: createHash("sha256").update(`e2e-${randomUUID()}`).digest("hex"),
    }),
  })) as { id: string };
  return device.id;
};

/** Un heartbeat del daemon (08 § Daemon) con Claude Code detectado y la recuperación del mes. */
export const heartbeat = async (
  accessToken: string,
  deviceId: string,
  backfill: { since: string; doneAt: string | null },
  cliVersion = "0.9.0",
): Promise<void> => {
  await api("/v1/devices/heartbeat", {
    token: accessToken,
    method: "POST",
    body: JSON.stringify({
      deviceId,
      cliVersion,
      collectors: [
        {
          toolKind: "claude_code",
          detected: true,
          harnessVersion: "2.1.341",
          testedRange: null,
          state: "ok",
          reason: null,
          since: null,
          malformed: {},
          lastEventAt: null,
        },
      ],
      discardedChannels: [],
      doctor: null,
      backfill,
    }),
  });
};

export const monthStart = (day: string): string => `${day.slice(0, 8)}01`;

export const seed = async (): Promise<Seeded> => {
  const accessToken = await prepare();
  const device = { id: await registerDevice(accessToken) };
  const now = new Date();
  // El dispositivo ya está instalado y con su mes recuperado: Tu trabajo no abre Primeros pasos.
  await heartbeat(accessToken, device.id, {
    since: monthStart(madridDay(now)),
    doneAt: now.toISOString(),
  });
  const today = madridDay(now);
  const yesterday = madridDay(new Date(now.getTime() - 86_400_000));
  const events = [
    event(device.id, madrid(yesterday, "09:00"), `${CATALOG.issueWithTask.number}-pantalla-login`),
    event(device.id, madrid(yesterday, "10:00"), `${CATALOG.issueClosedTask.number}-informes`),
    event(device.id, madrid(yesterday, "11:00"), "main"),
    event(device.id, madrid(yesterday, "11:10"), "main"),
    event(device.id, new Date(now.getTime() - 60_000), "main"),
  ];
  const result = (await api("/v1/ingest/events", {
    token: accessToken,
    method: "POST",
    body: JSON.stringify({ events }),
  })) as { accepted: number; rejected: unknown[] };
  if (result.accepted !== events.length) {
    throw new Error(`Ingesta: ${JSON.stringify(result)}`);
  }
  return { yesterday, today };
};
