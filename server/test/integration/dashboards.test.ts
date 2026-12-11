// Aceptación de P2.2b con Postgres real: `GET /v1/dashboards/home` da el gasto del mes de la persona
// desde `reporting.v_event_costs`; el total es la suma exacta (se redondea al presentar, D142), por
// día en Madrid y por suscripción; `personId` de otra persona, solo manager (D92).
import { randomUUID } from "node:crypto";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Hono } from "hono";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createReportingModule } from "../../src/modules/reporting/index.ts";
import { loadWorkCalendar } from "../../src/shared/config/work-calendar.ts";
import { createDatabase } from "../../src/shared/db/client.ts";
import { fixedClock, type Id, newId, periodOf } from "../../src/shared/kernel/index.ts";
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
const valued = async (person: string, at: string, subscription: string, costUsd: string) => {
  const id = randomUUID();
  const instant = new Date(at);
  await pool.query(
    `INSERT INTO usage.usage_events (id, event_id, person_id, device_id, session_id, tool_kind,
       provider_raw, model_raw, occurred_at, period, tok_input, tok_output, tok_cache_read,
       tok_cache_write_5m, tok_cache_write_1h, tok_reasoning, speed, parser_rev, estimated,
       ingested_at)
     VALUES ($1, $2, $3, $4, $5, 'claude_code', 'anthropic', 'claude-sonnet', $6, $7, 1, 1, 0, 0,
       0, 0, 'standard', 1, false, now())`,
    [id, `evt-${id}`, person, device, session, instant, periodOf(instant)],
  );
  await pool.query(
    `INSERT INTO valuation.valuations (usage_event_id, subscription_id, units, unit, cost_usd,
       units_method, fx_rate_date, valued_at)
     VALUES ($1, $2, $3, 'usd', $3, 'reported', '2026-12-04', now())`,
    [id, subscription, costUsd],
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
  const calendar = loadWorkCalendar();
  if (!calendar.ok) throw new Error(calendar.error.issues.join("; "));
  routes = createReportingModule({
    db,
    calendar: calendar.value,
    clock: fixedClock("2026-12-11T12:00:00Z"),
    personExists: async (id) =>
      (await pool.query("SELECT 1 FROM identity.persons WHERE id = $1", [id])).rowCount === 1,
  }).routes.dashboards;
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await container?.stop();
});

interface Home {
  week: string;
  today: string;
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
