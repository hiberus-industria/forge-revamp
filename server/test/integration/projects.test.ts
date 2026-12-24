// Aceptación de P3.2a con Postgres real (09 § Dashboards, D198–D201): la suma de Proyectos cuadra con
// el gasto imputado más «Sin imputar»; un mes cerrado sale de su snapshot, sin lo que llegó después;
// sin rol de manager no hay detalle por persona ni enlace al informe.
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createReadModelRefresh } from "../../src/modules/reporting/index.ts";
import { fixedClock, type Id, newId, periodOf } from "../../src/shared/kernel/index.ts";
import { postgresSweepRecorder } from "../../src/shared/sweeps/postgres.ts";
import { buildTestApp, type TestApp } from "../support/app.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";

const CLAUDE = "01938000-0000-7000-8000-000000000002";
const CODEX = "01938000-0000-7000-8000-000000000004";
const LAUNCH = new Date("2026-12-01T00:00:00+01:00");

let testDb: TestDb | undefined;
let pool: pg.Pool;
let now: Date;
let app: TestApp;

const ana = newId<"Person">();
const bea = newId<"Person">();
const device = randomUUID();
const session = randomUUID();
const ferroluz = randomUUID();
const ebro = randomUUID();
const gemelo = randomUUID();
const portal = randomUUID();
const modelo = randomUUID();
const ingesta = randomUUID();
const pedidos = randomUUID();
const issue = randomUUID();

interface Project {
  id: string;
  name: string;
  amountEur: string;
  hours: string;
  eurPerHour: string | null;
  high: boolean;
  days: { day: string; amountEur: string }[];
  notes: { rule: string; facts: Record<string, unknown> }[];
  tasks: { name: string | null; ref: string | null; amountEur: string; hours: string }[];
  workItems: { number: number; amountEur: string; tools: { toolKind: string }[] }[];
  persons: { name: string; amountEur: string }[] | null;
}
interface Dashboard {
  from: string;
  to: string;
  status: string;
  report: { period: string; status: string } | null;
  area: { amountEur: string; hours: string; eurPerHour: string | null };
  unattributed: { amountEur: string; events: number };
  withDays: boolean;
  clients: { id: string; name: string; amountEur: string; projects: Project[] }[];
}

/**
 * Un uso valorado (FX 1); la tarifa API, el doble. Sin tarea, queda sin imputar. Uno de Codex, de
 * terminal: 0 € y su tarifa API (D213).
 */
const use = async (
  at: string,
  cost: string,
  o: { chargeCode?: string | null; workItem?: string; person?: Id<"Person">; tool?: string } = {},
): Promise<void> => {
  const id = randomUUID();
  const instant = new Date(at);
  await pool.query(
    `INSERT INTO usage.usage_events (id, event_id, person_id, device_id, session_id, tool_kind,
       provider_raw, model_raw, occurred_at, period, tok_input, tok_output, tok_cache_read,
       tok_cache_write_5m, tok_cache_write_1h, tok_reasoning, speed, parser_rev, estimated,
       ingested_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'anthropic', 'raw', $7, $8, 1, 1, 0, 0, 0, 0, 'standard', 1,
       false, now())`,
    [
      id,
      `evt-${id}`,
      o.person ?? ana,
      device,
      session,
      o.tool ?? "claude_code",
      instant,
      periodOf(instant),
    ],
  );
  await pool.query(
    `INSERT INTO valuation.valuations (usage_event_id, subscription_id, model_id, units, unit,
       cost_usd, api_cost_usd, units_method, fx_rate_date, valued_at)
     VALUES ($1, $2, 'anthropic/claude-test', $3::numeric, 'usd', $4::numeric, $3::numeric * 2,
       'reported', '2026-12-01', now())`,
    o.tool === "codex" ? [id, CODEX, cost, "0"] : [id, CLAUDE, cost, cost],
  );
  await pool.query(
    `INSERT INTO attribution.attributions (usage_event_id, status, source, charge_code_id,
       work_item_id, work_item_source, version, resolved_at)
     VALUES ($1, $2, $3, $4, $5, $6, 1, now())`,
    [
      id,
      o.chargeCode ? "resolved" : "unresolved",
      o.chargeCode ? "work_item" : null,
      o.chargeCode ?? null,
      o.workItem ?? null,
      o.workItem ? "branch" : null,
    ],
  );
};

let entry = 0;
const hours = async (project: string, chargeCode: string | null, day: string, h: number) => {
  entry += 1;
  await pool.query(
    `INSERT INTO catalog.project_time_entries (external_id, project_id, charge_code_id,
       external_user, day, hours, synced_at) VALUES ($1, $2, $3, '7', $4, $5, now())`,
    [`te-${entry}`, project, chargeCode, day, h],
  );
};

const refresh = () =>
  createReadModelRefresh({ db: app.db, sweeps: postgresSweepRecorder(app.db, fixedClock(now)) })();

const manager = () =>
  app.tokens.as("kc-bea", { manager: true, email: "bea@hiberus.com", name: "Bea" });
const user = () => app.tokens.as("kc-ana", { email: "ana@hiberus.com", name: "Ana" });

const get = async (token: string, query = ""): Promise<Dashboard> => {
  const r = await app.call(token, "GET", `/v1/dashboards/projects${query}`);
  if (r.status !== 200) throw new Error(`${r.status} ${await r.text()}`);
  return (await r.json()) as Dashboard;
};
const project = (d: Dashboard, id: string): Project => {
  const p = d.clients.flatMap((c) => c.projects).find((x) => x.id === id);
  if (!p) throw new Error("proyecto no encontrado");
  return p;
};

beforeEach(async () => {
  testDb = await startTestDb();
  pool = testDb.pool;
  now = new Date("2026-12-18T10:00:00Z");
  app = await buildTestApp(testDb, { clock: { now: () => new Date(now) }, launch: LAUNCH });
  await pool.query(
    `INSERT INTO pricing.fx_rates (date, usd_eur, source) VALUES ('2026-12-01', 1, 'published')`,
  );
  await pool.query(
    `INSERT INTO identity.persons (id, keycloak_sub, email, name, created_at)
     VALUES ($1, 'kc-ana', 'ana@hiberus.com', 'Ana', now()),
            ($2, 'kc-bea', 'bea@hiberus.com', 'Bea', now())`,
    [ana, bea],
  );
  await pool.query(
    `INSERT INTO usage.sessions (id, device_id, tool_kind, external_id, started_at, last_event_at)
     VALUES ($1, $2, 'claude_code', 's1', now(), now())`,
    [session, device],
  );
  await pool.query(
    "INSERT INTO catalog.clients (id, name) VALUES ($1, 'Ferroluz'), ($2, 'Talleres Ebro')",
    [ferroluz, ebro],
  );
  await pool.query(
    `INSERT INTO catalog.projects (id, client_id, name)
     VALUES ($1, $3, 'Gemelo digital'), ($2, $4, 'Portal')`,
    [gemelo, portal, ferroluz, ebro],
  );
  await pool.query(
    `INSERT INTO catalog.charge_codes (id, project_id, name, status, synced_at)
     VALUES ($1, $4, 'Modelo', 'open', now()), ($2, $4, 'Ingesta', 'open', now()),
            ($3, $5, 'Pedidos', 'open', now())`,
    [modelo, ingesta, pedidos, gemelo, portal],
  );
  await pool.query(
    `INSERT INTO catalog.external_refs (id, entity_type, entity_id, system, kind, external_id)
     VALUES ($1, 'charge_code', $2, 'redmine', 'issue', '5120')`,
    [randomUUID(), modelo],
  );
  const repo = randomUUID();
  await pool.query(
    "INSERT INTO catalog.repositories (id, canonical) VALUES ($1, 'github.com/hiberus/gemelo')",
    [repo],
  );
  await pool.query(
    `INSERT INTO catalog.work_items (id, repository_id, number, title, state, charge_code_id, updated_at)
     VALUES ($1, $2, 212, 'Modelo térmico', 'open', $3, now())`,
    [issue, repo, modelo],
  );
  // Diciembre: Gemelo 30 € en 10 h (3 €/h) y Portal 10 € en 30 h. Media: 1 €/h.
  await use("2026-12-02T09:00:00Z", "15", { chargeCode: modelo, workItem: issue });
  // Las 23:30 UTC del 2 son ya el 3 en Madrid.
  await use("2026-12-02T23:30:00Z", "5", {
    chargeCode: modelo,
    workItem: issue,
    person: bea,
    tool: "opencode",
  });
  await use("2026-12-04T09:00:00Z", "10", { chargeCode: ingesta });
  await use("2026-12-04T10:00:00Z", "10", { chargeCode: pedidos });
  await use("2026-12-05T10:00:00Z", "2.5");
  await hours(gemelo, modelo, "2026-12-02", 4);
  await hours(gemelo, ingesta, "2026-12-03", 6);
  await hours(portal, pedidos, "2026-12-03", 30);
  await refresh();
});

afterEach(async () => {
  await stopTestDb(testDb);
});

describe("Proyectos (P3.2a)", () => {
  it("ordena por IA por hora y cuadra con lo imputado más «Sin imputar»", async () => {
    const d = await get(await manager());
    expect(d).toMatchObject({
      from: "2026-12",
      to: "2026-12",
      status: "open",
      area: { amountEur: "40.000000", hours: "40.00", eurPerHour: "1.000000" },
      unattributed: { amountEur: "2.500000", events: 1 },
    });
    expect(d.clients.map((c) => [c.name, c.amountEur])).toEqual([
      ["Ferroluz", "30.000000"],
      ["Talleres Ebro", "10.000000"],
    ]);
    const { rows } = await pool.query<{ s: string }>(
      "SELECT sum(cost_eur)::text AS s FROM reporting.v_event_costs WHERE period = '2026-12'",
    );
    expect(Number(d.area.amountEur) + Number(d.unattributed.amountEur)).toBe(Number(rows[0]?.s));

    const p = project(d, gemelo);
    expect(p).toMatchObject({ hours: "10.00", eurPerHour: "3.000000", high: true });
    expect(p.days).toEqual([
      { day: "2026-12-02", amountEur: "15.000000" },
      { day: "2026-12-03", amountEur: "5.000000" },
      { day: "2026-12-04", amountEur: "10.000000" },
    ]);
    expect(p.tasks).toMatchObject([
      { name: "Modelo", ref: "5120", amountEur: "20.000000", hours: "4.00" },
      { name: "Ingesta", ref: null, amountEur: "10.000000", hours: "6.00" },
    ]);
    expect(p.workItems).toMatchObject([
      {
        number: 212,
        amountEur: "20.000000",
        tools: [{ toolKind: "claude_code" }, { toolKind: "opencode" }],
      },
    ]);
    // P2: 20 de 30 €. P1 no: noviembre es anterior al lanzamiento (D201).
    expect(p.notes).toEqual([
      {
        rule: "concentration",
        facts: {
          chargeCodeId: modelo,
          name: "Modelo",
          ref: "5120",
          amountShare: 0.6667,
          hoursShare: 0.4,
        },
      },
    ]);
    expect(project(await get(await manager(), "?mode=api"), gemelo).amountEur).toBe("60.000000");
  });

  it("Codex de terminal no suma en Coste y sí en Tarifa API, también con el mes cerrado (D213)", async () => {
    await use("2026-12-03T09:00:00Z", "4", { chargeCode: modelo, workItem: issue, tool: "codex" });
    await refresh();
    const token = await manager();
    const check = async (query = "?period=2026-12") => {
      expect(project(await get(token, query), gemelo).amountEur).toBe("30.000000");
      expect(project(await get(token, `${query}&mode=api`), gemelo).amountEur).toBe("68.000000");
    };
    await check();
    now = new Date("2027-01-12T10:00:00Z");
    expect((await app.call(token, "POST", "/v1/periods/2026-12/close")).status).toBe(200);
    await check();
  });

  it("sin rol de manager, ni personas ni enlace al informe (D10, D198)", async () => {
    const seen = await get(await user());
    expect(seen.report).toBeNull();
    expect(seen.clients.flatMap((c) => c.projects).map((p) => p.persons)).toEqual([null, null]);
    expect(JSON.stringify(seen)).not.toMatch(/Ana|Bea/);
    expect(seen.area.amountEur).toBe("40.000000");

    const all = await get(await manager());
    expect(all.report).toEqual({ period: "2026-12", status: "open" });
    expect(project(all, gemelo).persons).toMatchObject([
      { name: "Ana", amountEur: "25.000000" },
      { name: "Bea", amountEur: "5.000000" },
    ]);
  });

  it("un mes cerrado sale de su snapshot; el siguiente se compara con él (P1)", async () => {
    now = new Date("2027-01-12T10:00:00Z");
    const token = await manager();
    expect((await app.call(token, "POST", "/v1/periods/2026-12/close")).status).toBe(200);
    // Después del cierre: un uso tardío, horas nuevas y el proyecto cambia de cliente.
    await use("2026-12-10T09:00:00Z", "7", { chargeCode: modelo });
    await hours(gemelo, modelo, "2026-12-10", 5);
    await pool.query("UPDATE catalog.projects SET client_id = $1 WHERE id = $2", [ebro, gemelo]);
    // Enero: Gemelo sube a 6 €/h.
    await use("2027-01-05T09:00:00Z", "12", { chargeCode: modelo });
    await hours(gemelo, modelo, "2027-01-05", 2);
    await refresh();

    const december = await get(token, "?period=2026-12");
    expect(december).toMatchObject({
      status: "closed",
      report: { period: "2026-12", status: "closed" },
      area: { amountEur: "40.000000", hours: "40.00" },
      unattributed: { amountEur: "2.500000" },
    });
    expect(december.clients.find((c) => c.id === ferroluz)?.projects).toHaveLength(1);

    const january = await get(token);
    expect(january.status).toBe("open");
    expect(project(january, gemelo)).toMatchObject({
      amountEur: "12.000000",
      eurPerHour: "6.000000",
      notes: [
        {
          rule: "variation",
          facts: { change: 1, previous: { from: "2026-12", to: "2026-12" } },
        },
      ],
    });

    // Los dos meses: el cerrado, de su snapshot, y el abierto, de lo vivo. El cierre no suma ajustes.
    const both = await get(token, "?period=2026-12..2027-01");
    expect(both.status).toBe("open");
    expect(both.area).toMatchObject({ amountEur: "52.000000", hours: "42.00" });

    now = new Date("2027-02-10T10:00:00Z");
    expect((await app.call(token, "POST", "/v1/periods/2027-01/close")).status).toBe(200);
    expect((await get(token, "?period=2027-01")).area.amountEur).toBe("12.000000");
  });

  it("un mes anterior al lanzamiento pero sin cerrar conserva su gasto por día (D214)", async () => {
    // Sus usos siguen ahí: solo los pierde uno cerrado, que sale del snapshot (period-close.test.ts).
    await use("2026-11-10T09:00:00Z", "8", { chargeCode: modelo });
    await refresh();
    const token = await user();
    const november = await get(token, "?period=2026-11");
    expect(november).toMatchObject({ status: "open", withDays: true });
    expect(project(november, gemelo).days).toEqual([{ day: "2026-11-10", amountEur: "8.000000" }]);
    const range = await get(token, "?period=2026-10..2026-12");
    expect(range.withDays).toBe(true);
    expect(project(range, gemelo).days).toHaveLength(4);
  });

  it("rechaza periodos y cifras no válidos", async () => {
    const token = await user();
    for (const q of [
      "?period=2026-13",
      "?period=2027-01",
      "?period=2026-12..2026-11",
      "?period=2025-01..2026-12",
      "?period=2026-10..2026-11..2026-12",
      "?mode=usd",
    ]) {
      expect((await app.call(token, "GET", `/v1/dashboards/projects${q}`)).status, q).toBe(400);
    }
    expect((await app.call(null, "GET", "/v1/dashboards/projects")).status).toBe(401);
  });
});
