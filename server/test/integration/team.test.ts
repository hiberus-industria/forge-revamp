// Aceptación de P3.2b con Postgres real (09 § Dashboards, D91, D92, D202–D206): el hallazgo y los
// trazos típicos sobre las vistas materializadas, «sin referencia» con menos de 10 entregadas, una
// issue con dos herramientas y lo que la API no envía a quien no es manager.
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createReadModelRefresh } from "../../src/modules/reporting/index.ts";
import { fixedClock, type Id, newId, periodOf } from "../../src/shared/kernel/index.ts";
import { postgresSweepRecorder } from "../../src/shared/sweeps/postgres.ts";
import { buildTestApp, type TestApp } from "../support/app.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";

const CLAUDE = "01938000-0000-7000-8000-000000000002";
const SONNET = "anthropic/claude-sonnet-test";
const NOW = new Date("2027-01-20T12:00:00Z");
const LAUNCH = new Date("2026-12-15T00:00:00+01:00");
const PATH = "/v1/dashboards/team";

let testDb: TestDb | undefined;
let pool: pg.Pool;
let app: TestApp;

const ana = newId<"Person">();
const bea = newId<"Person">();
const carla = newId<"Person">();
const dani = newId<"Person">();
const device = randomUUID();
const repo = randomUUID();
const acme = randomUUID();
const ferroluz = randomUUID();
const nexo = randomUUID();
const taskOf = new Map<string, string>([
  [acme, randomUUID()],
  [ferroluz, randomUUID()],
  [nexo, randomUUID()],
]);

interface Normal {
  median: number | null;
  sample: number;
}
interface Share {
  share: number | null;
  sample: number;
  red: boolean;
}
interface Typical {
  id: string;
  costEur: string;
  durationDays: number | null;
  reviewRounds: number | null;
  sessions: { day: string; highContext: boolean }[];
  milestones: { mergedAt: string | null };
  ciRedAt: string | null;
}
interface Group {
  issues: number;
  medianCostEur: number;
  reviewRounds: number | null;
  typical: Typical | null;
}
interface Dashboard {
  status: string;
  previous: { from: string; to: string } | null;
  delivered: number;
  facets: {
    clients: { id: string; name: string }[];
    toolKinds: string[];
    persons: { id: string; name: string }[] | null;
  };
  findings: { rule: string; type: string | null; ratio: number; group: Group; rest: Group }[];
  types: {
    type: string | null;
    delivered: number;
    reference: boolean;
    costEur: Normal & { change: number | null; rise: boolean };
    durationDays: Normal;
    ciRed: Share;
    highContextSessions: number | null;
    mix: { modelName: string | null; effort: string | null; share: number }[];
    typical: Typical | null;
  }[];
  tools: { toolKind: string; issues: number; costEur: Normal; reviewRounds: Normal }[];
  persons: {
    type: string;
    rows: {
      id: string;
      name: string;
      delivered: number;
      medianCostEur: number | null;
      highContextSessions: number | null;
      highCost: boolean;
    }[];
  } | null;
}

interface Part {
  person: Id<"Person">;
  cost: number;
  tool?: string;
  /** Tres llamadas por encima del 70 % del límite. */
  full?: boolean;
}

const startSession = async (tool: string): Promise<string> => {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO usage.sessions (id, device_id, tool_kind, external_id, started_at, last_event_at)
     VALUES ($1, $2, $3, $4, now(), now())`,
    [id, device, tool, id],
  );
  return id;
};

/** Un uso; sin `cost`, aún sin valorar, y sin `issue`, sin imputar. */
const use = async (o: {
  person: Id<"Person">;
  session: string;
  tool: string;
  at: Date;
  input: number;
  initiator: string;
  cost?: number;
  issue?: { id: string; chargeCode: string | undefined };
}): Promise<void> => {
  const event = randomUUID();
  await pool.query(
    `INSERT INTO usage.usage_events (id, event_id, person_id, device_id, session_id, tool_kind,
       provider_raw, model_raw, occurred_at, period, tok_input, tok_output, tok_cache_read,
       tok_cache_write_5m, tok_cache_write_1h, tok_reasoning, speed, parser_rev, estimated,
       ingested_at, initiator, effort)
     VALUES ($1::uuid, $1::uuid::text, $2, $3, $4, $5, 'anthropic', 'raw', $6, $7, $8, 1, 0, 0, 0, 0, 'standard', 1,
       false, now(), $9, 'medium')`,
    [event, o.person, device, o.session, o.tool, o.at, periodOf(o.at), o.input, o.initiator],
  );
  if (o.cost !== undefined) {
    await pool.query(
      `INSERT INTO valuation.valuations (usage_event_id, subscription_id, model_id, units, unit,
         cost_usd, api_cost_usd, units_method, fx_rate_date, valued_at)
       VALUES ($1, $2, $3, 1, 'usd', $4::numeric, $4::numeric, 'reported', '2026-12-01', now())`,
      [event, CLAUDE, SONNET, o.cost],
    );
  }
  if (o.issue) {
    await pool.query(
      `INSERT INTO attribution.attributions (usage_event_id, status, source, charge_code_id,
         work_item_id, work_item_source, resolved_at)
       VALUES ($1, 'resolved', 'work_item', $2, $3, 'branch', now())`,
      [event, o.issue.chargeCode, o.issue.id],
    );
  }
};

let number = 0;
/** Una issue entregada con su PR (rama 2 días antes del merge) y una sesión por parte del coste. */
const deliver = async (o: {
  type: string;
  closedAt: string;
  parts: Part[];
  client?: string;
  ciRed?: boolean;
}): Promise<string> => {
  number += 1;
  const id = randomUUID();
  const pr = randomUUID();
  const closed = new Date(o.closedAt);
  const before = (hours: number) => new Date(closed.getTime() - hours * 3_600_000);
  const chargeCode = taskOf.get(o.client ?? acme);
  await pool.query(
    `INSERT INTO catalog.work_items (id, repository_id, number, title, state, type, closed_at,
       state_reason, charge_code_id, labels, updated_at)
     VALUES ($1, $2, $3, $4, 'closed', $5, $6, 'completed', $7, '{}', now())`,
    [id, repo, number, `Issue ${number}`, o.type, closed, chargeCode],
  );
  await pool.query(
    `INSERT INTO catalog.change_requests (id, repository_id, number, title, head_branch, base_branch,
       head_sha, state, created_at, ready_at, merged_at, closed_at, updated_at)
     VALUES ($1, $2, $3, 'PR', $4, 'main', 'sha', 'merged', $5, $6, $7, $7, now())`,
    [pr, repo, 1000 + number, `${number}-rama`, before(48), before(6), closed],
  );
  await pool.query(
    "INSERT INTO catalog.change_request_work_items (change_request_id, work_item_id) VALUES ($1, $2)",
    [pr, id],
  );
  await pool.query(
    `INSERT INTO catalog.change_request_reviews (change_request_id, external_id, state, by_bot,
       commit_sha, submitted_at)
     VALUES ($1, $2, 'commented', false, 'sha', $3)`,
    [pr, `r-${number}`, before(3)],
  );
  if (o.ciRed) {
    await pool.query(
      `INSERT INTO catalog.change_request_checks (change_request_id, head_sha, kind, external_id,
         name, conclusion, attempt, completed_at)
       VALUES ($1, 'sha', 'workflow_run', $2, 'ci', 'failure', 1, $3)`,
      [pr, `k-${number}`, before(5)],
    );
  }
  for (const [i, p] of o.parts.entries()) {
    const tool = p.tool ?? "claude_code";
    const session = await startSession(tool);
    for (let call = 0; call < 3; call++) {
      await use({
        person: p.person,
        session,
        tool,
        at: new Date(before(24 - i).getTime() + call * 60_000),
        input: p.full ? 150_000 : 20_000,
        initiator: call === 0 ? "user" : "agent",
        cost: call === 0 ? p.cost : 0,
        issue: { id, chargeCode },
      });
    }
  }
  return id;
};

const manager = () =>
  app.tokens.as("kc-bea", { manager: true, email: "bea@hiberus.com", name: "Bea Manager" });
const user = () => app.tokens.as("kc-ana", { email: "ana@hiberus.com", name: "Ana Usuaria" });

const get = async (token: string, query = ""): Promise<Dashboard> => {
  const r = await app.call(token, "GET", `${PATH}${query}`);
  if (r.status !== 200) throw new Error(`${r.status} ${await r.text()}`);
  return (await r.json()) as Dashboard;
};

beforeAll(async () => {
  testDb = await startTestDb();
  pool = testDb.pool;
  app = await buildTestApp(testDb, { clock: fixedClock(NOW), launch: LAUNCH });
  await pool.query(
    `INSERT INTO pricing.fx_rates (date, usd_eur, source) VALUES ('2026-12-01', 1, 'published')`,
  );
  await pool.query(
    `INSERT INTO pricing.models (id, vendor, display_name, api_price_provider, context_window)
     VALUES ($1, 'anthropic', 'Sonnet', 'anthropic', 200000)`,
    [SONNET],
  );
  await pool.query(
    `INSERT INTO identity.persons (id, keycloak_sub, email, name, created_at)
     VALUES ($1, 'kc-ana', 'ana@hiberus.com', 'Ana Usuaria', now()),
            ($2, 'kc-bea', 'bea@hiberus.com', 'Bea Manager', now()),
            ($3, 'kc-carla', 'carla@hiberus.com', 'Carla Usuaria', now()),
            ($4, 'kc-dani', 'dani@hiberus.com', 'Dani Usuario', now())`,
    [ana, bea, carla, dani],
  );
  await pool.query(
    "INSERT INTO catalog.repositories (id, canonical) VALUES ($1, 'github.com/hiberus/x')",
    [repo],
  );
  for (const [client, name] of [
    [acme, "Acme"],
    [ferroluz, "Ferroluz"],
    [nexo, "Nexo"],
  ] as const) {
    const project = randomUUID();
    await pool.query("INSERT INTO catalog.clients (id, name) VALUES ($1, $2)", [client, name]);
    await pool.query("INSERT INTO catalog.projects (id, client_id, name) VALUES ($1, $2, $3)", [
      project,
      client,
      name,
    ]);
    await pool.query(
      `INSERT INTO catalog.charge_codes (id, project_id, name, status, synced_at)
       VALUES ($1, $2, 'Tarea', 'open', now())`,
      [taskOf.get(client), project],
    );
  }

  // Enero: 10 Feature de Ana con el contexto lleno (≈ 21 €) y 10 de Bea sin él (≈ 10 €).
  for (let i = 0; i < 10; i++) {
    await deliver({
      type: "Feature",
      closedAt: `2027-01-${String(5 + i).padStart(2, "0")}T12:00:00Z`,
      parts: [{ person: ana, cost: 20 + i / 5, full: true }],
      ciRed: i === 0,
    });
    await deliver({
      type: "Feature",
      closedAt: `2027-01-${String(5 + i).padStart(2, "0")}T12:00:00Z`,
      // Las dos herramientas en cada una: 7 € con Claude Code (Bea) y 3 € con opencode (Ana).
      parts: [
        { person: bea, cost: 7 },
        { person: ana, cost: 3, tool: "opencode" },
      ],
      client: i === 0 ? ferroluz : acme,
    });
  }
  // 9 Bug en enero: sin referencia. Y 9 Feature en diciembre: no llega a la muestra.
  for (let i = 0; i < 9; i++) {
    await deliver({
      type: "Bug",
      closedAt: "2027-01-08T12:00:00Z",
      parts: [{ person: bea, cost: 2 }],
    });
    await deliver({
      type: "Feature",
      closedAt: "2026-12-20T12:00:00Z",
      parts: [{ person: bea, cost: 5 }],
    });
  }
  // Carla solo tiene una issue en curso, de Nexo; Dani, un uso de diciembre sin valorar ni imputar.
  const ongoing = randomUUID();
  const nexoTask = taskOf.get(nexo);
  await pool.query(
    `INSERT INTO catalog.work_items (id, repository_id, number, title, state, type, charge_code_id,
       labels, updated_at)
     VALUES ($1, $2, 900, 'En curso', 'open', 'Feature', $3, '{}', now())`,
    [ongoing, repo, nexoTask],
  );
  await use({
    person: carla,
    session: await startSession("opencode"),
    tool: "opencode",
    at: new Date("2027-01-19T09:00:00Z"),
    input: 1_000,
    initiator: "user",
    cost: 1,
    issue: { id: ongoing, chargeCode: nexoTask },
  });
  await use({
    person: dani,
    session: await startSession("claude_code"),
    tool: "claude_code",
    at: new Date("2026-12-31T22:59:00Z"),
    input: 1_000,
    initiator: "user",
  });
  await createReadModelRefresh({
    db: app.db,
    sweeps: postgresSweepRecorder(app.db, fixedClock(NOW)),
  })();
}, 120_000);

afterAll(async () => {
  await stopTestDb(testDb);
});

describe("Equipo (P3.2b)", () => {
  it("el titular es el hallazgo, con una issue típica por grupo", async () => {
    const d = await get(await manager());
    expect(d).toMatchObject({
      status: "open",
      // Diciembre empezó sin Forge (lanzamiento, el 15): no se compara (D201).
      previous: null,
      delivered: 29,
    });
    const [f] = d.findings;
    expect(f).toMatchObject({
      rule: "full_context",
      type: "Feature",
      ratio: 2.09,
      group: { issues: 10, medianCostEur: 20.9, reviewRounds: 1 },
      rest: { issues: 10, medianCostEur: 10, reviewRounds: 1 },
    });
    // Mediana 20,9: 20,8 (día 9) y 21 (día 10) empatan; gana la más reciente.
    expect(f?.group.typical).toMatchObject({
      costEur: "21.000000",
      durationDays: 2,
      reviewRounds: 1,
      sessions: [{ day: "2027-01-09", highContext: true }],
      milestones: { mergedAt: "2027-01-10T12:00:00.000Z" },
      ciRedAt: null,
    });
    expect(f?.rest.typical?.sessions).toHaveLength(2);
  });

  it("con el lanzamiento el día 1, compara con ese mes (D201)", async () => {
    const other = await buildTestApp(testDb as TestDb, {
      clock: fixedClock(NOW),
      launch: new Date("2026-12-01T00:00:00+01:00"),
      tokens: app.tokens,
    });
    const r = await other.call(await user(), "GET", PATH);
    const d = (await r.json()) as Dashboard;
    expect(d.previous).toEqual({ from: "2026-12", to: "2026-12" });
    // Diciembre tiene 9 Feature: no llega a la muestra.
    expect(d.types[0]).toMatchObject({ type: "Feature", costEur: { change: null, rise: false } });
  });

  it("un tipo con menos de 10 entregadas no tiene referencia", async () => {
    const { types } = await get(await user());
    expect(types).toMatchObject([
      {
        type: "Feature",
        delivered: 20,
        reference: true,
        durationDays: { median: 2, sample: 20 },
        ciRed: { share: 0.05, sample: 20, red: false },
        highContextSessions: 10,
        mix: [{ modelName: "Sonnet", effort: "medium", share: 1 }],
        // Sin periodo comparable (D201).
        costEur: { change: null, rise: false },
      },
      { type: "Bug", delivered: 9, reference: false, costEur: { median: null }, typical: null },
    ]);
  });

  it("una issue con dos herramientas cuenta una vez y su coste se reparte (D202)", async () => {
    const d = await get(await user());
    expect(d.tools).toMatchObject([
      { toolKind: "claude_code", issues: 29 },
      {
        toolKind: "opencode",
        issues: 0,
        costEur: { median: 3, sample: 10 },
        reviewRounds: { median: null, sample: 0 },
      },
    ]);
    expect((await get(await user(), "?tool=opencode")).delivered).toBe(0);
    expect((await get(await user(), "?tool=claude_code")).delivered).toBe(29);
  });

  it("filtra por cliente y por varios meses", async () => {
    const token = await user();
    const d = await get(token, `?clientId=${ferroluz}`);
    expect(d.delivered).toBe(1);
    // La barra sigue ofreciendo todo lo del periodo.
    expect(d.facets.clients.map((c) => c.name)).toEqual(["Acme", "Ferroluz"]);
    const both = await get(token, "?period=2026-12..2027-01");
    expect(both.delivered).toBe(38);
    // Octubre es anterior al lanzamiento (D201).
    expect(both.previous).toBeNull();
  });

  it("sin rol de manager, ni nombres ni comparaciones entre personas (D92)", async () => {
    const token = await user();
    const seen = await get(token);
    expect(seen.persons).toBeNull();
    expect(seen.facets.persons).toBeNull();
    const body = JSON.stringify(seen);
    for (const secret of [ana, bea, carla, "Ana", "Bea", "Carla"])
      expect(body).not.toContain(secret);
    // Tampoco filtrando, ni siquiera por ella misma.
    for (const id of [ana, bea]) {
      expect((await app.call(token, "GET", `${PATH}?personId=${id}`)).status).toBe(403);
    }
  });

  it("un manager compara personas: cada issue, de la que más gastó en ella (D203)", async () => {
    const token = await manager();
    const d = await get(token);
    expect(d.facets.persons?.map((p) => p.name)).toEqual(["Ana Usuaria", "Bea Manager"]);
    expect(d.persons).toMatchObject({
      type: "Feature",
      rows: [
        {
          id: ana,
          name: "Ana Usuaria",
          delivered: 10,
          medianCostEur: 20.9,
          highContextSessions: 10,
          // Mediana del equipo: 15 €.
          highCost: true,
        },
        { id: bea, delivered: 10, medianCostEur: 10, highContextSessions: 0, highCost: false },
        { id: carla, delivered: 0, medianCostEur: null, highContextSessions: null },
      ],
    });
    const mine = await get(token, `?personId=${ana}`);
    expect(mine.delivered).toBe(10);
    expect(mine.persons?.rows).toHaveLength(3);
  });

  it("un manager ve a quien ha usado IA sin entregar nada, con los filtros puestos (D191)", async () => {
    const token = await manager();
    const rows = async (query: string) =>
      (await get(token, query)).persons?.rows.map((p) => [p.name, p.delivered]);
    // Sin ninguna entregada con el filtro, la lista sigue ahí.
    expect((await get(token, `?clientId=${nexo}`)).delivered).toBe(0);
    expect(await rows(`?clientId=${nexo}`)).toEqual([["Carla Usuaria", 0]]);
    // Ana usó opencode en issues que son de Bea.
    expect(await rows("?tool=opencode")).toEqual([
      ["Ana Usuaria", 0],
      ["Carla Usuaria", 0],
    ]);
    // El último minuto de diciembre en Madrid, aunque el uso no tenga ni coste ni tarea.
    expect(await rows("?period=2026-12")).toContainEqual(["Dani Usuario", 0]);
    expect(await rows("?period=2027-01")).not.toContainEqual(["Dani Usuario", 0]);
    // El filtro de personas sigue siendo el de las entregadas.
    expect((await get(token)).facets.persons).toHaveLength(2);
  });

  it("rechaza filtros no válidos", async () => {
    const token = await manager();
    for (const [query, status] of [
      ["?period=2027-02", 400],
      ["?period=2025-01..2027-01", 400],
      ["?clientId=acme", 400],
      ["?tool=Claude%20Code", 400],
      ["?personId=ana", 404],
      [`?personId=${randomUUID()}`, 404],
    ] as const) {
      expect((await app.call(token, "GET", `${PATH}${query}`)).status, query).toBe(status);
    }
    expect((await app.call(null, "GET", PATH)).status).toBe(401);
  });
});
