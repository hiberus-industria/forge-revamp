// Aceptación de P2.2b con Postgres real: `GET /v1/dashboards/home` da el gasto del mes de la persona
// desde `reporting.v_event_costs`; el total es la suma exacta (se redondea al presentar, D142), por
// día en Madrid y por suscripción; `personId` de otra persona, solo manager (D92). P2.4b (D165): lo
// pendiente de «Horas», la cuenta atrás al cierre y las issues de la semana con sus sesiones.
import { randomUUID } from "node:crypto";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Hono } from "hono";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createReportingModule } from "../../src/modules/reporting/index.ts";
import { loadWorkCalendar } from "../../src/shared/config/work-calendar.ts";
import { createDatabase } from "../../src/shared/db/client.ts";
import { type Day, fixedClock, type Id, newId, periodOf } from "../../src/shared/kernel/index.ts";
import { startPostgres } from "./postgres.ts";

const COPILOT = "01938000-0000-7000-8000-000000000001";
const CLAUDE = "01938000-0000-7000-8000-000000000002";

let container: StartedPostgreSqlContainer;
let pool: pg.Pool;
let routes: ReturnType<typeof createReportingModule>["routes"]["dashboards"];

const device = randomUUID();
const session = randomUUID();
const ana = newId<"Person">();
const bea = newId<"Person">();
const carla = newId<"Person">();
const carlaRoot = randomUUID();
const carlaSub = randomUUID();
const ongoing = randomUUID();
const delivered = randomUUID();
const dropped = randomUUID();

type Role = "user" | "manager";
const as = (person: Id<"Person">, role: Role = "user") =>
  new Hono<{
    Variables: { current: { person: { id: Id<"Person"> }; roles: readonly Role[] } };
  }>()
    .use(async (c, next) => {
      c.set("current", { person: { id: person }, roles: [role] });
      await next();
    })
    .route("/", routes);

/** Un uso valorado: evento, valoración en USD y su FX (la vista calcula los euros). */
const valued = async (
  person: string,
  at: string,
  subscription: string,
  costUsd: string,
  inSession = session,
): Promise<string> => {
  const id = randomUUID();
  const instant = new Date(at);
  await pool.query(
    `INSERT INTO usage.usage_events (id, event_id, person_id, device_id, session_id, tool_kind,
       provider_raw, model_raw, occurred_at, period, tok_input, tok_output, tok_cache_read,
       tok_cache_write_5m, tok_cache_write_1h, tok_reasoning, speed, parser_rev, estimated,
       ingested_at)
     VALUES ($1, $2, $3, $4, $5, 'claude_code', 'anthropic', 'claude-sonnet', $6, $7, 1, 1, 0, 0,
       0, 0, 'standard', 1, false, now())`,
    [id, `evt-${id}`, person, device, inSession, instant, periodOf(instant)],
  );
  await pool.query(
    `INSERT INTO valuation.valuations (usage_event_id, subscription_id, units, unit, cost_usd,
       units_method, fx_rate_date, valued_at)
     VALUES ($1, $2, $3, 'usd', $3, 'reported', '2026-12-04', now())`,
    [id, subscription, costUsd],
  );
  return id;
};

/** Un uso de Carla imputado a una issue (sin tarea: basta la issue para «Tus issues»). */
const onIssue = async (at: string, costUsd: string, workItem: string, inSession = carlaRoot) => {
  const id = await valued(carla, at, CLAUDE, costUsd, inSession);
  await pool.query(
    `INSERT INTO attribution.attributions (usage_event_id, status, work_item_id, work_item_source, resolved_at)
     VALUES ($1, 'unresolved', $2, 'branch', now())`,
    [id, workItem],
  );
};

beforeAll(async () => {
  ({ container, pool } = await startPostgres());
  const db = createDatabase(pool);
  await pool.query(
    `INSERT INTO pricing.fx_rates (date, usd_eur, source) VALUES ('2026-12-04', 0.923457, 'published')`,
  );
  await pool.query(
    `INSERT INTO identity.persons (id, keycloak_sub, email, name, created_at)
     VALUES ($1, 'kc-ana', 'ana@hiberus.com', 'Ana', now()), ($2, 'kc-bea', 'bea@hiberus.com', 'Bea', now())`,
    [ana, bea],
  );
  await pool.query(
    `INSERT INTO usage.sessions (id, device_id, tool_kind, external_id, started_at, last_event_at)
     VALUES ($1, $2, 'claude_code', 's1', now(), now())`,
    [session, device],
  );
  // Ana: el 1 de diciembre a las 00:30 de Madrid (aún 30 de noviembre en UTC) cuenta en diciembre.
  await valued(ana, "2026-11-30T23:30:00Z", CLAUDE, "1.111111");
  await valued(ana, "2026-12-01T10:00:00Z", CLAUDE, "2.222222");
  await valued(ana, "2026-12-01T11:00:00Z", COPILOT, "0.333333");
  await valued(ana, "2026-12-10T09:00:00Z", CLAUDE, "4.444444");
  await valued(ana, "2026-11-20T09:00:00Z", CLAUDE, "50"); // noviembre
  await valued(bea, "2026-12-02T09:00:00Z", COPILOT, "7");
  // Carla: una issue en curso, una entregada el miércoles 9 y una cerrada sin completar.
  await pool.query(
    `INSERT INTO identity.persons (id, keycloak_sub, email, name, created_at)
     VALUES ($1, 'kc-carla', 'carla@hiberus.com', 'Carla', now())`,
    [carla],
  );
  await pool.query(
    `INSERT INTO usage.sessions (id, device_id, tool_kind, external_id, parent_external_id, started_at, last_event_at)
     VALUES ($1, $3, 'claude_code', 'c-root', NULL, now(), now()),
            ($2, $3, 'claude_code', 'c-sub', 'c-root', now(), now())`,
    [carlaRoot, carlaSub, device],
  );
  const repo = randomUUID();
  await pool.query(
    `INSERT INTO catalog.repositories (id, canonical) VALUES ($1, 'github.com/hiberus/picking')`,
    [repo],
  );
  await pool.query(
    `INSERT INTO catalog.work_items (id, repository_id, number, title, state, type, closed_at, state_reason, updated_at)
     VALUES ($1, $4, 42, 'Exportar a CSV', 'open', 'Feature', NULL, NULL, now()),
            ($2, $4, 43, 'Arreglar el login', 'closed', 'Bug', '2026-12-09T15:00:00Z', 'completed', now()),
            ($3, $4, 44, 'Probar MQTT', 'closed', NULL, '2026-12-08T15:00:00Z', 'not_planned', now())`,
    [ongoing, delivered, dropped, repo],
  );
  await onIssue("2026-12-10T09:00:00Z", "1", ongoing);
  await onIssue("2026-12-01T10:00:00Z", "2", delivered);
  await onIssue("2026-12-09T08:00:00Z", "3", delivered, carlaSub); // subagente: suma en su raíz
  await onIssue("2026-11-10T08:00:00Z", "1", delivered); // fuera del calendario: solo en el coste
  await onIssue("2026-12-08T09:00:00Z", "1", dropped);
  const calendar = loadWorkCalendar();
  if (!calendar.ok) throw new Error(calendar.error.issues.join("; "));
  routes = createReportingModule({
    db,
    calendar: calendar.value,
    clock: fixedClock("2026-12-11T12:00:00Z"),
    personExists: async (id) =>
      (await pool.query("SELECT 1 FROM identity.persons WHERE id = $1", [id])).rowCount === 1,
    pendingDays: async (person) =>
      person === carla
        ? {
            unconfirmed: [{ day: "2026-12-10" as Day, minutes: 90 }],
            rejected: ["2026-12-03" as Day],
          }
        : { unconfirmed: [], rejected: [] },
  }).routes.dashboards;
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await container?.stop();
});

interface Home {
  week: string;
  today: string;
  pending: { unconfirmed: string[]; minutes: number; costEur: string; rejected: string[] };
  close: { period: string; target: string; daysLeft: number } | null;
  issues: {
    from: string;
    to: string;
    items: {
      number: number;
      type: string | null;
      delivered: boolean;
      costEur: string;
      sessions: { day: string; costEur: string }[];
    }[];
  };
  spend: {
    period: string;
    totalEur: string;
    forecastEur: string | null;
    days: { day: string; costEur: string; workingDay: boolean; confirmed: boolean }[];
    subscriptions: { id: string; name: string; costEur: string }[];
  };
}

const home = async (app: ReturnType<typeof as>, query = "") => {
  const res = await app.request(`/home${query}`);
  return { status: res.status, body: (await res.json()) as Home };
};

describe("GET /v1/dashboards/home (gasto del mes)", () => {
  it("el total es la suma exacta de v_event_costs del mes de la persona", async () => {
    const { status, body } = await home(as(ana));
    expect(status).toBe(200);
    expect(body.week).toBe("2026-12-07");
    expect(body.today).toBe("2026-12-11");
    expect(body.spend.period).toBe("2026-12");
    const exact = await pool.query<{ total: string }>(
      `SELECT sum(cost_eur)::text AS total FROM reporting.v_event_costs
       WHERE person_id = $1 AND period = '2026-12'`,
      [ana],
    );
    expect(Number(body.spend.totalEur)).toBe(Number(exact.rows[0]?.total));
    expect(body.spend.totalEur).toBe("7.490261"); // cada uso a 0,923457, redondeado a 6 decimales por la vista
    expect(body.spend.forecastEur).toBe("21.400746"); // 7,490261 × 20 / 7
  });

  it("por día en Madrid y por suscripción", async () => {
    const { body } = await home(as(ana));
    const day1 = body.spend.days[0];
    expect(day1).toEqual({
      day: "2026-12-01",
      costEur: "3.386008",
      workingDay: true,
      confirmed: false,
    });
    expect(body.spend.days[7]).toMatchObject({ day: "2026-12-08", workingDay: false });
    expect(body.spend.subscriptions).toEqual([
      { id: CLAUDE, name: "Claude Enterprise", costEur: "7.182442" },
      { id: COPILOT, name: "Copilot", costEur: "0.307819" },
    ]);
  });

  it("otra semana da el mes de su domingo, sin previsión si no es el de hoy", async () => {
    const { body } = await home(as(ana), "?week=2026-11-23");
    expect(body.spend.period).toBe("2026-11");
    expect(body.spend.totalEur).toBe("46.172850");
    expect(body.spend.forecastEur).toBeNull();
  });

  it("week no válida → 400", async () => {
    expect((await home(as(ana), "?week=2026-12-08")).status).toBe(400); // martes
    expect((await home(as(ana), "?week=ayer")).status).toBe(400);
  });

  it("personId de otra persona: solo manager (D92)", async () => {
    expect((await home(as(ana), `?personId=${bea}`)).status).toBe(403);
    expect((await home(as(ana), `?personId=${ana}`)).status).toBe(200);
    const manager = await home(as(ana, "manager"), `?personId=${bea}`);
    expect(manager.status).toBe(200);
    expect(manager.body.spend.totalEur).toBe("6.464199");
    expect((await home(as(ana, "manager"), `?personId=${randomUUID()}`)).status).toBe(404);
  });
});

describe("GET /v1/dashboards/home (Tu trabajo, D165)", () => {
  it("entregadas en la semana y en curso, de más a menos coste, con sus sesiones", async () => {
    const { body } = await home(as(carla));
    expect(body.issues.from).toBe("2026-11-23");
    expect(body.issues.to).toBe("2026-12-11");
    expect(body.issues.items).toEqual([
      expect.objectContaining({
        number: 43,
        type: "Bug",
        delivered: true,
        costEur: "5.540742", // 2 + 3 + 1 USD a 0,923457; el del 10 de noviembre también cuenta
        // El subagente del día 9 suma en su sesión raíz, que empezó el día 1.
        sessions: [{ day: "2026-12-01", costEur: "4.617285", highContext: false }],
      }),
      expect.objectContaining({
        number: 42,
        delivered: false,
        costEur: "0.923457",
        sessions: [{ day: "2026-12-10", costEur: "0.923457", highContext: false }],
      }),
    ]);
  });

  it("una semana anterior no ve lo que vino después", async () => {
    const { body } = await home(as(carla), "?week=2026-11-30");
    expect(body.issues.to).toBe("2026-12-06");
    // La #43 tuvo uso esa semana y seguía abierta al acabarla; la #42 aún no tenía uso.
    expect(body.issues.items.map((i) => [i.number, i.delivered, i.costEur])).toEqual([
      [43, false, "2.770371"],
    ]);
  });

  it("lo pendiente de «Horas» con su coste y, fuera del día 25, sin cuenta atrás", async () => {
    const { body } = await home(as(carla));
    expect(body.pending).toEqual({
      unconfirmed: ["2026-12-10"],
      minutes: 90,
      costEur: "0.923457",
      rejected: ["2026-12-03"],
    });
    expect(body.close).toBeNull();
    expect((await home(as(ana))).body.issues.items).toEqual([]);
  });
});
