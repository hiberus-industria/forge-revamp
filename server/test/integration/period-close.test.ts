// Aceptación de P3.3a con Postgres real (06 § Cierre de periodo, D192–D196): cerrar congela el mes;
// lo tardío y lo movido después sale como ajuste en el cierre siguiente, sin contar dos veces;
// reabrir solo el último y recerrar da la versión +1; un modelo sin decidir impide cerrar y uno sin
// precio no; el informe de un mes cerrado sale de sus snapshots y su Excel cuadra con ellos. Y de
// P4.6a: qué se conserva al mover la fecha de lanzamiento y borrar los usos (D214).
import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import type pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prCommentLabels } from "../../src/main/pr-comment.ts";
import {
  createPrComments,
  createReadModelRefresh,
  type PullRequestComments,
} from "../../src/modules/reporting/index.ts";
import { type Day, type Id, newId, ok, startOfDay } from "../../src/shared/kernel/index.ts";
import { postgresSweepRecorder } from "../../src/shared/sweeps/postgres.ts";
import { buildTestApp, type TestApp } from "../support/app.ts";
import type { TestTokens } from "../support/jwt.ts";
import { startTestDb, stopTestDb, type TestDb } from "../support/postgres.ts";

const CLAUDE = "01938000-0000-7000-8000-000000000002";
const CODEX = "01938000-0000-7000-8000-000000000004";
const LAUNCH = new Date("2026-11-01T00:00:00+01:00");

let testDb: TestDb | undefined;
let pool: pg.Pool;
let now: Date;

const ana = newId<"Person">();
const boss = newId<"Person">();
const device = randomUUID();
const session = randomUUID();
const client = randomUUID();
const picking = randomUUID();
const almacen = randomUUID();
const tarea = randomUUID();
const otra = randomUUID();
const issue = randomUUID();
const repo = randomUUID();
const pr = randomUUID();

/** App con el reloj de la prueba (se mueve cambiando `now`). */
const appAt = (launch = LAUNCH, tokens?: TestTokens): Promise<TestApp> =>
  buildTestApp(testDb as TestDb, {
    clock: { now: () => new Date(now) },
    launch,
    ...(tokens ? { tokens } : {}),
  });

const managerToken = (app: TestApp) =>
  app.tokens.as("kc-boss", { manager: true, email: "boss@hiberus.com", name: "Jefa" });

interface UseOptions {
  chargeCode?: string | null;
  workItem?: string | null;
  unpriced?: boolean;
  /** De Codex de terminal (D213): coste 0; `costUsd` es su tarifa API. */
  codex?: boolean;
}

/** Un uso valorado e imputado a la tarea dada (con o sin issue). */
const use = async (at: string, costUsd: string, opts: UseOptions = {}): Promise<string> => {
  const id = randomUUID();
  const instant = new Date(at);
  const period = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
  })
    .format(instant)
    .slice(0, 7);
  await pool.query(
    `INSERT INTO usage.usage_events (id, event_id, person_id, device_id, session_id, tool_kind,
       provider_raw, model_raw, occurred_at, period, tok_input, tok_output, tok_cache_read,
       tok_cache_write_5m, tok_cache_write_1h, tok_reasoning, speed, parser_rev, estimated,
       ingested_at)
     VALUES ($1, $2, $3, $4, $5, $8, $9, 'model', $6, $7, 1, 1, 0, 0,
       0, 0, 'standard', 1, false, now())`,
    [
      id,
      `evt-${id}`,
      ana,
      device,
      session,
      instant,
      period,
      opts.codex ? "codex" : "claude_code",
      opts.codex ? "openai" : "anthropic",
    ],
  );
  await settle(id, costUsd, opts);
  return id;
};

/** Lo que hacen los barridos del worker con un uso guardado: valorarlo e imputarlo. */
const settle = async (id: string, costUsd: string, opts: UseOptions = {}): Promise<void> => {
  await pool.query(
    `INSERT INTO valuation.valuations (usage_event_id, subscription_id, model_id, units, unit,
       cost_usd, api_cost_usd, units_method, fx_rate_date, valued_at)
     VALUES ($1, $2, $6, $3, 'usd', $5, $3, $4, '2026-11-02', now())`,
    [
      id,
      opts.codex ? CODEX : CLAUDE,
      opts.unpriced ? "0" : costUsd,
      opts.unpriced ? "unpriced" : "reported",
      opts.unpriced || opts.codex ? "0" : costUsd,
      opts.codex ? "openai/gpt-5.3-codex" : "anthropic/claude-sonnet-5.5",
    ],
  );
  const chargeCode = opts.chargeCode === undefined ? tarea : opts.chargeCode;
  await pool.query(
    `INSERT INTO attribution.attributions (usage_event_id, status, source, charge_code_id,
       work_item_id, work_item_source, version, resolved_at)
     VALUES ($1, $2, $3, $4, $5, $6, 1, now())`,
    [
      id,
      chargeCode ? "resolved" : "unresolved",
      chargeCode ? "work_item" : null,
      chargeCode,
      opts.workItem ?? null,
      opts.workItem ? "branch" : null,
    ],
  );
};

const json = async <T>(r: Response): Promise<T> => {
  if (r.status >= 300) throw new Error(`${r.status} ${await r.text()}`);
  return (await r.json()) as T;
};

interface Summary {
  period: string;
  status: string;
  snapshotVersion: number;
  closeBlockedBy: string | null;
  reopenReason: string | null;
  closedAt: string | null;
  closedBy: string | null;
  beforeLaunch: boolean;
}

interface Checklist extends Summary {
  undecidedModels: { raw: string; uses: number }[];
  unvalued: { total: number };
  people: { name: string; confirmed: string[]; unconfirmed: string[] }[];
  subscriptions: { code: string; costEur: string; events: number; unpricedEvents: number }[];
  adjustments: { adjustsPeriod: string; costEur: string; events: number }[];
}

interface Report {
  status: string;
  snapshotVersion: number | null;
  totals: { costEur: string; hours: string; eurPerHour: string | null; unpricedEvents: number };
  projects: {
    name: string;
    costEur: string;
    tasks: {
      name: string;
      ref: string | null;
      hours: string;
      workItems: { number: number; pullRequests: { number: number }[] }[];
    }[];
  }[];
  adjustments: { adjustsPeriod: string; projectName: string; costEur: string }[];
}

const snapshotSum = async (period: string, adjusts: string | null = null) =>
  (
    await pool.query<{ s: string | null }>(
      `SELECT sum(s.cost_eur)::text AS s FROM valuation.period_snapshots s
       JOIN periods.periods p ON p.period = s.period AND p.snapshot_version = s.snapshot_version
       WHERE s.period = $1 AND s.adjusts_period IS NOT DISTINCT FROM $2`,
      [period, adjusts],
    )
  ).rows[0]?.s ?? null;

beforeEach(async () => {
  testDb = await startTestDb();
  pool = testDb.pool;
  now = new Date("2026-12-10T10:00:00Z");
  await pool.query(
    `INSERT INTO pricing.fx_rates (date, usd_eur, source) VALUES ('2026-11-02', 0.9, 'published')`,
  );
  await pool.query(
    `INSERT INTO identity.persons (id, keycloak_sub, email, name, created_at)
     VALUES ($1, 'kc-ana', 'ana@hiberus.com', 'Ana', now()),
            ($2, 'kc-boss', 'boss@hiberus.com', 'Jefa', now())`,
    [ana, boss],
  );
  await pool.query(
    `INSERT INTO usage.sessions (id, device_id, tool_kind, external_id, started_at, last_event_at)
     VALUES ($1, $2, 'claude_code', 's1', now(), now())`,
    [session, device],
  );
  await pool.query("INSERT INTO catalog.clients (id, name) VALUES ($1, 'Ferroluz')", [client]);
  await pool.query(
    `INSERT INTO catalog.projects (id, client_id, name)
     VALUES ($1, $3, 'Picking'), ($2, $3, 'Almacén')`,
    [picking, almacen, client],
  );
  await pool.query(
    `INSERT INTO catalog.charge_codes (id, project_id, name, status, synced_at)
     VALUES ($1, $3, 'Desarrollo', 'open', now()), ($2, $4, 'Soporte', 'open', now())`,
    [tarea, otra, picking, almacen],
  );
  await pool.query(
    `INSERT INTO catalog.external_refs (id, entity_type, entity_id, system, kind, external_id)
     VALUES ($1, 'charge_code', $2, 'redmine', 'issue', '4821')`,
    [randomUUID(), tarea],
  );
  await pool.query(
    "INSERT INTO catalog.repositories (id, canonical) VALUES ($1, 'github.com/hiberus/picking')",
    [repo],
  );
  await pool.query(
    `INSERT INTO catalog.work_items (id, repository_id, number, title, state, charge_code_id, updated_at)
     VALUES ($1, $2, 56, 'Exportar a CSV', 'closed', $3, now())`,
    [issue, repo, tarea],
  );
  await pool.query(
    `INSERT INTO catalog.change_requests (id, repository_id, number, title, head_branch, base_branch,
       head_sha, head_integration, updated_at, state, created_at)
     VALUES ($1, $2, 101, 'Exportar a CSV', '56-csv', 'main', 'abc', false, now(), 'merged', now())`,
    [pr, repo],
  );
  await pool.query(
    "INSERT INTO catalog.change_request_work_items (change_request_id, work_item_id) VALUES ($1, $2)",
    [pr, issue],
  );
  await pool.query(
    `INSERT INTO catalog.project_time_entries (external_id, project_id, charge_code_id, external_user,
       day, hours, synced_at)
     VALUES ('te-1', $1, $2, '7', '2026-11-03', 8, now()), ('te-2', $1, $2, '7', '2026-11-04', 2, now())`,
    [picking, tarea],
  );
  // Noviembre: 10 $ con issue, 5 $ sin ella y un uso sin precio; el 3 confirmado, el 4 no.
  await use("2026-11-03T09:00:00Z", "10", { workItem: issue });
  await use("2026-11-04T09:00:00Z", "5");
  await use("2026-11-04T10:00:00Z", "0", { unpriced: true });
  await pool.query(
    "INSERT INTO attribution.confirmed_days (person_id, day, confirmed_at) VALUES ($1, '2026-11-03', now())",
    [ana],
  );
});

afterEach(async () => {
  await stopTestDb(testDb);
});

describe("cierre de mes (P3.3a)", () => {
  it("lista los meses desde el lanzamiento y aplica el orden y las guardas (D192)", async () => {
    await use("2026-10-15T09:00:00Z", "1"); // anterior al lanzamiento
    const app = await appAt();
    const token = await managerToken(app);
    const list = await json<{ items: Summary[] }>(await app.call(token, "GET", "/v1/periods"));
    expect(list.items.map((p) => [p.period, p.closeBlockedBy])).toEqual([
      ["2026-12", "not_finished"],
      ["2026-11", null],
    ]);
    expect((await app.call(token, "POST", "/v1/periods/2026-12/close")).status).toBe(409);
    expect((await app.call(token, "POST", "/v1/periods/2026-10/close")).status).toBe(409);
    expect((await app.call(token, "GET", "/v1/periods/2026-10/checklist")).status).toBe(404);

    const closed = await json<Summary>(await app.call(token, "POST", "/v1/periods/2026-11/close"));
    expect(closed).toMatchObject({ status: "closed", snapshotVersion: 1, closedBy: "Jefa" });
    expect((await app.call(token, "POST", "/v1/periods/2026-11/close")).status).toBe(409);

    // Sin rol de manager, nada de esto.
    const anaToken = await app.tokens.as("kc-ana", { email: "ana@hiberus.com", name: "Ana" });
    expect((await app.call(anaToken, "GET", "/v1/periods")).status).toBe(403);
    expect(
      (await app.call(anaToken, "GET", `/v1/reports/clients/${client}?period=2026-11`)).status,
    ).toBe(403);
  });

  it("un modelo sin decidir impide cerrar; un uso sin precio no (D50, D103)", async () => {
    const pending = await use("2026-11-05T09:00:00Z", "1");
    const alias = randomUUID();
    await pool.query(
      `INSERT INTO pricing.model_aliases (id, raw, status, updated_at) VALUES ($1, 'mystery-1', 'pending', now())`,
      [alias],
    );
    await pool.query("DELETE FROM valuation.valuations WHERE usage_event_id = $1", [pending]);
    await pool.query(
      `INSERT INTO valuation.pending_valuations (usage_event_id, reason, model_alias_id, since, last_tried_at)
       VALUES ($1, 'model_pending', $2, now(), now())`,
      [pending, alias],
    );
    const app = await appAt();
    const token = await managerToken(app);
    const checklist = await json<Checklist>(
      await app.call(token, "GET", "/v1/periods/2026-11/checklist"),
    );
    expect(checklist.closeBlockedBy).toBe("blocked");
    expect(checklist.undecidedModels).toEqual([
      expect.objectContaining({ raw: "mystery-1", uses: 1 }),
    ]);
    expect(checklist.unvalued.total).toBe(1);
    expect(checklist.people).toEqual([
      {
        personId: ana,
        name: "Ana",
        confirmed: ["2026-11-03"],
        unconfirmed: ["2026-11-04", "2026-11-05"],
      },
    ]);
    expect(checklist.subscriptions).toEqual([
      expect.objectContaining({
        code: "claude_enterprise",
        costEur: "13.500000",
        events: 3,
        unpricedEvents: 1,
      }),
    ]);
    expect((await app.call(token, "POST", "/v1/periods/2026-11/close")).status).toBe(409);

    await pool.query("UPDATE pricing.model_aliases SET status = 'unpriced' WHERE id = $1", [alias]);
    await pool.query("DELETE FROM valuation.pending_valuations WHERE usage_event_id = $1", [
      pending,
    ]);
    expect((await app.call(token, "POST", "/v1/periods/2026-11/close")).status).toBe(200);
    const closed = await json<Checklist>(
      await app.call(token, "GET", "/v1/periods/2026-11/checklist"),
    );
    expect(closed.subscriptions[0]).toMatchObject({ events: 3, unpricedEvents: 1 });
  });

  it("cerrar congela; lo tardío y lo movido sale como ajuste una sola vez (D55, D194)", async () => {
    const app = await appAt();
    const token = await managerToken(app);
    await json(await app.call(token, "POST", "/v1/periods/2026-11/close"));
    const before = await snapshotSum("2026-11");
    expect(before).toBe("13.500000");

    // Después del cierre: un uso tardío de noviembre y una tarea movida de proyecto (D119).
    await use("2026-11-20T09:00:00Z", "2");
    await pool.query("UPDATE catalog.charge_codes SET project_id = $1 WHERE id = $2", [
      almacen,
      tarea,
    ]);
    expect(await snapshotSum("2026-11")).toBe(before);
    const report = await json<Report>(
      await app.call(token, "GET", `/v1/reports/clients/${client}?period=2026-11`),
    );
    expect(report.status).toBe("closed");
    expect(report.totals.costEur).toBe("13.500000");

    // La previsión del cierre de diciembre ya enseña el ajuste.
    await use("2026-12-02T09:00:00Z", "1", { chargeCode: otra });
    now = new Date("2027-01-10T10:00:00Z");
    const preview = await json<Checklist>(
      await app.call(token, "GET", "/v1/periods/2026-12/checklist"),
    );
    expect(preview.adjustments).toEqual([
      expect.objectContaining({ adjustsPeriod: "2026-11", costEur: "1.800000", events: 1 }),
    ]);
    await json(await app.call(token, "POST", "/v1/periods/2026-12/close"));
    expect(await snapshotSum("2026-12")).toBe("0.900000");
    expect(await snapshotSum("2026-12", "2026-11")).toBe("1.800000");
    // El movimiento de proyecto sale como dos filas que se anulan en el total, pero cambian de proyecto.
    const moved = await pool.query(
      `SELECT project_id, sum(cost_eur)::text AS c FROM valuation.period_snapshots
       WHERE period = '2026-12' AND adjusts_period = '2026-11' GROUP BY project_id ORDER BY c`,
    );
    expect(moved.rows).toEqual([
      { project_id: picking, c: "-13.500000" },
      { project_id: almacen, c: "15.300000" },
    ]);

    // Un segundo lote tardío de noviembre: el cierre de enero solo publica lo nuevo.
    await use("2026-11-21T09:00:00Z", "3");
    now = new Date("2027-02-10T10:00:00Z");
    await json(await app.call(token, "POST", "/v1/periods/2027-01/close"));
    expect(await snapshotSum("2027-01", "2026-11")).toBe("2.700000");
  });

  it("un proyecto que cambia de cliente ajusta los dos informes y no sale en el cierre (D194)", async () => {
    const app = await appAt();
    const token = await managerToken(app);
    await json(await app.call(token, "POST", "/v1/periods/2026-11/close"));
    const other = await json<{ id: string }>(
      await app.call(token, "POST", "/v1/clients", { name: "Talleres Ebro" }),
    );
    await json(await app.call(token, "PATCH", `/v1/projects/${picking}`, { clientId: other.id }));

    now = new Date("2027-01-10T10:00:00Z");
    const adjustments = async (period: string) =>
      (await json<Checklist>(await app.call(token, "GET", `/v1/periods/${period}/checklist`)))
        .adjustments;
    await use("2026-12-02T09:00:00Z", "1", { chargeCode: otra });
    expect(await adjustments("2026-12")).toEqual([]);
    await json(await app.call(token, "POST", "/v1/periods/2026-12/close"));
    expect(await adjustments("2026-12")).toEqual([]);
    const adjusted = async (id: string) =>
      (
        await json<Report>(await app.call(token, "GET", `/v1/reports/clients/${id}?period=2026-12`))
      ).adjustments.map((a) => [a.adjustsPeriod, a.projectName, a.costEur]);
    expect(await adjusted(client)).toEqual([["2026-11", "Picking", "-13.500000"]]);
    expect(await adjusted(other.id)).toEqual([["2026-11", "Picking", "13.500000"]]);

    // Otro cambio de cliente y, en la misma suscripción, un uso tardío: solo sale este.
    await json(await app.call(token, "PATCH", `/v1/projects/${picking}`, { clientId: client }));
    await use("2026-11-20T09:00:00Z", "2");
    await use("2027-01-04T09:00:00Z", "1", { chargeCode: otra });
    now = new Date("2027-02-10T10:00:00Z");
    const late = [
      expect.objectContaining({ adjustsPeriod: "2026-11", costEur: "1.800000", events: 1 }),
    ];
    expect(await adjustments("2027-01")).toEqual(late);
    await json(await app.call(token, "POST", "/v1/periods/2027-01/close"));
    expect(await adjustments("2027-01")).toEqual(late);
  });

  it("reabrir solo el último mes cerrado; recerrar da la versión +1 con sus ajustes (D192)", async () => {
    const app = await appAt();
    const token = await managerToken(app);
    await json(await app.call(token, "POST", "/v1/periods/2026-11/close"));
    now = new Date("2027-01-10T10:00:00Z");
    await use("2026-11-20T09:00:00Z", "2");
    await json(await app.call(token, "POST", "/v1/periods/2026-12/close"));

    expect(
      (await app.call(token, "POST", "/v1/periods/2026-11/reopen", { reason: "error" })).status,
    ).toBe(409);
    expect(
      (await app.call(token, "POST", "/v1/periods/2026-12/reopen", { reason: " " })).status,
    ).toBe(400);
    const reopened = await json<Summary>(
      await app.call(token, "POST", "/v1/periods/2026-12/reopen", { reason: "Faltaba un uso" }),
    );
    expect(reopened).toMatchObject({ status: "open", reopenReason: "Faltaba un uso" });

    // Mientras está reabierto, otro tardío de noviembre; al recerrar se recalculan sus ajustes.
    await use("2026-11-21T09:00:00Z", "3");
    const again = await json<Summary>(await app.call(token, "POST", "/v1/periods/2026-12/close"));
    expect(again.snapshotVersion).toBe(2);
    expect(await snapshotSum("2026-12", "2026-11")).toBe("4.500000");
    const audit = await pool.query(
      "SELECT action FROM shared.audit_log WHERE entity_type = 'period' ORDER BY at",
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      "periods.close",
      "periods.close",
      "periods.reopen",
      "periods.close",
    ]);
  });

  it("con el mes cerrado, sus días no se confirman ni cuentan en la cuenta atrás (D196)", async () => {
    const app = await appAt();
    const token = await managerToken(app);
    const anaToken = await app.tokens.as("kc-ana", { email: "ana@hiberus.com", name: "Ana" });
    const home = async () =>
      (await json<{ close: unknown }>(await app.call(anaToken, "GET", "/v1/dashboards/home")))
        .close;
    // El 10 de diciembre ya pasó la fecha objetivo de noviembre (2 de diciembre): «cierre pendiente».
    expect(await home()).toEqual({ period: "2026-11", target: "2026-12-02", daysLeft: null });
    await json(await app.call(token, "POST", "/v1/periods/2026-11/close"));
    expect(await home()).toBeNull();
    const confirm = await app.call(anaToken, "POST", "/v1/me/timesheets/2026-11-04/confirm", {
      version: "x",
    });
    expect(confirm.status).toBe(409);
  });

  it("el informe de un mes cerrado sale de sus snapshots y el Excel cuadra (D49, D195)", async () => {
    const app = await appAt();
    const token = await managerToken(app);
    const draft = await json<Report>(
      await app.call(token, "GET", `/v1/reports/clients/${client}?period=2026-11`),
    );
    expect(draft.status).toBe("open");
    await json(await app.call(token, "POST", "/v1/periods/2026-11/close"));
    // Horas de Redmine que cambian después del cierre no cambian el informe (D195).
    await pool.query(
      "UPDATE catalog.project_time_entries SET hours = 1 WHERE external_id = 'te-1'",
    );
    const report = await json<Report>(
      await app.call(token, "GET", `/v1/reports/clients/${client}?period=2026-11`),
    );
    expect(report).toMatchObject({
      status: "closed",
      snapshotVersion: 1,
      totals: { costEur: "13.500000", hours: "10.00", eurPerHour: "1.35", unpricedEvents: 1 },
    });
    expect(report.projects).toHaveLength(1);
    const task = report.projects[0]?.tasks[0];
    expect(task).toMatchObject({ name: "Desarrollo", ref: "4821", hours: "10.00" });
    expect(task?.workItems).toEqual([
      expect.objectContaining({
        number: 56,
        pullRequests: [expect.objectContaining({ number: 101 })],
      }),
    ]);
    expect(JSON.stringify(report)).not.toContain("Ana");

    const xlsx = await app.call(
      token,
      "GET",
      `/v1/reports/clients/${client}?period=2026-11&format=xlsx`,
    );
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers.get("content-disposition")).toContain("forge-ferroluz-2026-11.xlsx");
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await xlsx.arrayBuffer());
    const detail = book.getWorksheet("Detalle");
    let sum = 0;
    detail?.eachRow((row, i) => {
      if (i > 1) sum += Number(row.getCell(6).value ?? 0);
    });
    expect(sum.toFixed(6)).toBe(await snapshotSum("2026-11"));
  });

  it("Codex de terminal no va en el informe de cliente: borrador, mes cerrado, ajustes y Excel (D213)", async () => {
    const app = await appAt();
    const token = await managerToken(app);
    const path = (period: string) => `/v1/reports/clients/${client}?period=${period}`;
    const report = async (period: string) =>
      json<Report>(await app.call(token, "GET", path(period)));
    /** Todas las celdas del Excel. */
    const cells = async (period: string) => {
      const res = await app.call(token, "GET", `${path(period)}&format=xlsx`);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(await res.arrayBuffer());
      const rows: unknown[] = [];
      for (const sheet of book.worksheets) sheet.eachRow((r) => rows.push(r.values));
      return rows;
    };
    const codexRows = async (period: string) =>
      (
        await pool.query(
          `SELECT adjusts_period, sum(cost_eur)::text AS cost, sum(api_cost_eur)::text AS api,
             sum(events)::int AS events
           FROM valuation.period_snapshots WHERE period = $1 AND subscription_id = $2
           GROUP BY adjusts_period`,
          [period, CODEX],
        )
      ).rows;

    // El borrador no cambia: ni coste, ni tarifa API, ni usos, ni usos sin precio, ni modelos.
    const draft = await report("2026-11");
    const draftCells = await cells("2026-11");
    await use("2026-11-05T09:00:00Z", "40", { workItem: issue, codex: true });
    await use("2026-11-05T10:00:00Z", "0", { unpriced: true, codex: true });
    expect(await report("2026-11")).toEqual(draft);
    expect(await cells("2026-11")).toEqual(draftCells);

    // El snapshot sí lo guarda, con su tarifa API; el informe del mes cerrado no lo lee.
    await json(await app.call(token, "POST", "/v1/periods/2026-11/close"));
    expect(await codexRows("2026-11")).toEqual([
      { adjusts_period: null, cost: "0.000000", api: "36.000000", events: 2 },
    ]);
    const closed = await report("2026-11");
    expect(closed.totals).toEqual(draft.totals);
    expect(closed.projects).toEqual(draft.projects);
    expect(JSON.stringify(closed)).not.toContain("codex");
    expect(JSON.stringify(await cells("2026-11"))).not.toContain("codex");

    // Un uso tardío: se publica como ajuste en diciembre y el informe tampoco lo enseña.
    await use("2026-11-20T09:00:00Z", "8", { codex: true });
    await use("2026-12-02T09:00:00Z", "1");
    now = new Date("2027-01-10T10:00:00Z");
    await json(await app.call(token, "POST", "/v1/periods/2026-12/close"));
    expect(await codexRows("2026-12")).toEqual([
      { adjusts_period: "2026-11", cost: "0.000000", api: "7.200000", events: 1 },
    ]);
    expect((await report("2026-12")).adjustments).toEqual([]);
  });

  it("avisa de lo que no llega desde antes de fin de mes, salvo si va a otro sitio (D55, D104)", async () => {
    const app = await appAt();
    const token = await managerToken(app);
    const status = async (label: string, tools: unknown[]) => {
      const id = randomUUID();
      await pool.query(
        `INSERT INTO identity.devices (id, person_id, label, os, arch, machine_hash, created_at)
         VALUES ($1, $2, $3, 'linux', 'amd64', $3, now())`,
        [id, ana, label],
      );
      await pool.query(
        `INSERT INTO identity.device_status (device_id, at, cli_version, tools)
         VALUES ($1, $2, '0.6.0', $3)`,
        [id, now, JSON.stringify(tools)],
      );
    };
    const tool = (toolKind: string, state: string, reason: string, since: string) => ({
      toolKind,
      detected: true,
      version: "1.0.0",
      state,
      reason,
      since,
      malformed: {},
      lastUseAt: null,
    });
    await status("ana-pc", [
      tool("claude_code", "missing_calls", "no_tokens", "2026-11-28T09:00:00Z"),
      tool("opencode", "no_telemetry", "port_closed", "2026-11-20T09:00:00Z"),
      tool("codex", "no_telemetry", "managed", "2026-11-20T09:00:00Z"),
      tool("copilot_cli", "no_telemetry", "other_destination", "2026-11-20T09:00:00Z"),
      // Desde diciembre: no afecta a noviembre.
      tool("copilot_vscode", "no_telemetry", "config_missing", "2026-12-02T09:00:00Z"),
    ]);
    const { warnings } = await json<{ warnings: { kind: string; toolKind: string }[] }>(
      await app.call(token, "GET", "/v1/periods/2026-11/checklist"),
    );
    expect(warnings.map((w) => [w.kind, w.toolKind])).toEqual([
      ["no_telemetry", "opencode"],
      ["missing_calls", "claude_code"],
    ]);
  });

  it("la revaloración y el recálculo no escriben en un mes cerrado (D193)", async () => {
    const app = await appAt();
    const token = await managerToken(app);
    await json(await app.call(token, "POST", "/v1/periods/2026-11/close"));
    const ids = (await pool.query<{ id: string }>("SELECT id FROM usage.usage_events")).rows.map(
      (r) => r.id as Id<"UsageEvent">,
    );
    await pool.query("UPDATE catalog.work_items SET charge_code_id = $1 WHERE id = $2", [
      otra,
      issue,
    ]);
    await app.modules.attribution.recompute({ kind: "work_items", ids: [issue as Id<"WorkItem">] });
    const after = await pool.query<{ charge_code_id: string }>(
      "SELECT DISTINCT charge_code_id FROM attribution.attributions WHERE usage_event_id = ANY($1)",
      [ids],
    );
    expect(after.rows.map((r) => r.charge_code_id)).toEqual([tarea]);
  });
});

describe("corte de F4: se mueve el lanzamiento y se borran los usos (P4.6a, D214)", () => {
  /** El corte es el 20 de enero de 2027. */
  const CUT = startOfDay("2027-01-20" as Day);

  /** Lo que borra el corte (phase-4.md § P4.6c); lo demás se conserva. */
  const wipe = () =>
    pool.query(
      `TRUNCATE valuation.pending_valuations, valuation.valuations, attribution.attributions,
         attribution.manual_assignments, usage.usage_events, usage.sessions,
         attribution.active_contexts, attribution.confirmed_days, timesheets.timesheet_lines,
         timesheets.daily_timesheets`,
    );

  /** Comentarios de GitHub: los publicados y cuántas veces se escribe. */
  const github = () => {
    const posted = new Map<string, string>();
    let writes = 0;
    const comments: PullRequestComments = {
      find: async () => ok(null),
      create: async (_repository, number, body) => {
        writes += 1;
        posted.set(`c-${number}`, body);
        return ok(`c-${number}`);
      },
      update: async (_repository, id, body) => {
        writes += 1;
        posted.set(id, body);
        return ok(true);
      },
    };
    return { posted, comments, writes: () => writes };
  };

  it("lo cerrado se conserva en solo lectura, el primer cierre no lo ajusta y lo anterior no entra", async () => {
    // Antes del corte: noviembre y diciembre cerrados, con ajustes tardíos y una PR comentada.
    await pool.query("UPDATE catalog.repositories SET visibility = 'private'");
    await pool.query(
      "UPDATE catalog.change_requests SET created_at = '2026-11-02T09:00:00Z', state = 'open'",
    );
    const before = await appAt();
    const token = await managerToken(before);
    const anaToken = await before.tokens.as("kc-ana", { email: "ana@hiberus.com", name: "Ana" });
    await json(await before.call(token, "POST", "/v1/periods/2026-11/close"));
    await use("2026-11-20T09:00:00Z", "2");
    await use("2026-12-02T09:00:00Z", "4", { workItem: issue });
    now = new Date("2027-01-10T10:00:00Z");
    await json(await before.call(token, "POST", "/v1/periods/2026-12/close"));
    expect(await snapshotSum("2026-12", "2026-11")).toBe("1.800000");
    // Tardíos que el cierre de enero habría publicado, y lo que se lleva en enero.
    await use("2026-11-21T09:00:00Z", "3");
    await use("2026-12-21T09:00:00Z", "5");
    await use("2027-01-05T09:00:00Z", "6");

    const hub = github();
    const publisher = (launch: Date) =>
      createPrComments({
        db: before.db,
        comments: hub.comments,
        labels: prCommentLabels,
        sweeps: postgresSweepRecorder(before.db, { now: () => now }),
        clock: { now: () => now },
        launch,
      });
    const refresh = () =>
      createReadModelRefresh({
        db: before.db,
        sweeps: postgresSweepRecorder(before.db, { now: () => now }),
      })();
    await refresh();
    await publisher(LAUNCH)(null);
    const comment = hub.posted.get("c-101");
    expect(comment).toContain("12,60 €");

    const closedMonths = ["2026-12", "2026-11"];
    /** Todo lo que enseña un mes cerrado, con la fecha que sea. */
    const kept = async (app: TestApp) => {
      const out: unknown[] = [];
      for (const period of closedMonths) {
        const checklist = await json<Checklist>(
          await app.call(token, "GET", `/v1/periods/${period}/checklist`),
        );
        const path = `/v1/reports/clients/${client}?period=${period}`;
        const report = await json<Report>(await app.call(token, "GET", path));
        const book = new ExcelJS.Workbook();
        await book.xlsx.load(
          await (await app.call(token, "GET", `${path}&format=xlsx`)).arrayBuffer(),
        );
        const cells: unknown[] = [];
        for (const sheet of book.worksheets) sheet.eachRow((row) => cells.push(row.values));
        const spend = [];
        for (const mode of ["cost", "api"]) {
          const { area, unattributed, clients } = await projects(app, anaToken, period, mode);
          spend.push({
            area,
            unattributed,
            projects: clients.flatMap((c) => c.projects).map(({ days: _, ...p }) => p),
          });
        }
        const { subscriptions, adjustments, closedAt, closedBy, snapshotVersion } = checklist;
        out.push({ subscriptions, adjustments, closedAt, closedBy, snapshotVersion });
        out.push(report, cells, spend);
      }
      return out;
    };
    const projects = async (app: TestApp, who: string, period: string, mode = "cost") =>
      json<{
        withDays: boolean;
        area: { amountEur: string };
        unattributed: unknown;
        clients: { projects: { amountEur: string; days: { day: string }[] }[] }[];
      }>(await app.call(who, "GET", `/v1/dashboards/projects?period=${period}&mode=${mode}`));
    const daysOf = (d: Awaited<ReturnType<typeof projects>>) =>
      d.clients.flatMap((c) => c.projects.flatMap((p) => p.days));
    const original = await kept(before);
    expect(await projects(before, anaToken, "2026-12")).toMatchObject({ withDays: true });
    expect(daysOf(await projects(before, anaToken, "2026-12"))).not.toEqual([]);
    const periodRows = async () =>
      (await pool.query("SELECT * FROM periods.periods ORDER BY period")).rows;
    const periodsBefore = await periodRows();

    // El corte: primero la fecha y después el borrado.
    now = new Date("2027-01-20T07:00:00Z");
    const after = await appAt(CUT, before.tokens);
    expect(daysOf(await projects(after, anaToken, "2026-12"))).toEqual([]);
    await wipe();
    await refresh();

    // Los meses cerrados siguen en la lista, en solo lectura y con las mismas cifras.
    const months = async () =>
      (await json<{ items: Summary[] }>(await after.call(token, "GET", "/v1/periods"))).items.map(
        (p) => [p.period, p.status, p.beforeLaunch],
      );
    expect(await months()).toEqual([
      ["2027-01", "open", false],
      ["2026-12", "closed", true],
      ["2026-11", "closed", true],
    ]);
    expect(await kept(after)).toEqual(original);
    for (const period of closedMonths) {
      const reopen = await after.call(token, "POST", `/v1/periods/${period}/reopen`, {
        reason: "error",
      });
      expect(reopen.status).toBe(409);
      expect(await reopen.json()).toMatchObject({ title: "Mes anterior al lanzamiento" });
      expect((await after.call(token, "POST", `/v1/periods/${period}/close`)).status).toBe(409);
    }
    expect(await periodRows()).toEqual(periodsBefore);

    // Proyectos no enseña el gasto por día si el periodo incluye uno de ellos, a nadie.
    for (const who of [token, anaToken]) {
      for (const period of ["2026-12", "2026-12..2027-01"]) {
        const d = await projects(after, who, period);
        expect(d.withDays).toBe(false);
        expect(daysOf(d)).toEqual([]);
        expect(Number(d.area.amountEur)).toBeGreaterThan(0);
      }
      expect((await projects(after, who, "2027-01")).withDays).toBe(true);
    }

    // La cola de un CLI sin actualizar: lo anterior al día del corte no vuelve a entrar.
    const { id: anaDevice } = await json<{ id: string }>(
      await after.call(anaToken, "POST", "/v1/devices", {
        deviceId: null,
        label: "ana-pc",
        os: "linux",
        arch: "amd64",
        machineHash: "a".repeat(64),
      }),
    );
    const sent = (n: number, occurredAt: string) => ({
      schema: "forge.usage.v1",
      eventId: `sha256:${String(n).repeat(64)}`,
      occurredAt,
      deviceId: anaDevice,
      tool: { kind: "claude_code", version: "2.1.341" },
      parserRev: 1,
      session: { externalId: "s1" },
      provider: { raw: "anthropic" },
      model: { raw: "claude-sonnet-5-5" },
      tokens: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
        reasoning: 0,
      },
      speed: "standard",
      reported: { costUsd: null, credits: null },
      context: { repo: null, branch: null, path: null, pathKind: null },
      durationMs: null,
      estimated: false,
    });
    const ingested = await json<{
      accepted: number;
      rejected: { index: number; reason: string }[];
    }>(
      await after.call(anaToken, "POST", "/v1/ingest/events", {
        events: [
          sent(1, "2026-12-02T09:00:00Z"),
          sent(2, "2027-01-19T22:59:59Z"),
          sent(3, "2027-01-19T23:00:00Z"),
        ],
      }),
    );
    expect(ingested.accepted).toBe(1);
    expect(ingested.rejected.map((r) => [r.index, r.reason])).toEqual([
      [0, "before_launch"],
      [1, "before_launch"],
    ]);

    // Una issue y una PR nuevas, con ese uso.
    const newIssue = randomUUID();
    const newPr = randomUUID();
    await pool.query(
      `INSERT INTO catalog.work_items (id, repository_id, number, title, state, charge_code_id, updated_at)
       VALUES ($1, $2, 57, 'Filtros', 'open', $3, now())`,
      [newIssue, repo, tarea],
    );
    await pool.query(
      `INSERT INTO catalog.change_requests (id, repository_id, number, title, head_branch,
         base_branch, head_sha, head_integration, updated_at, state, created_at)
       VALUES ($1, $2, 102, 'Filtros', '57-filtros', 'main', 'abc', false, now(), 'open', $3)`,
      [newPr, repo, CUT],
    );
    await pool.query(
      "INSERT INTO catalog.change_request_work_items (change_request_id, work_item_id) VALUES ($1, $2)",
      [newPr, newIssue],
    );
    const { rows } = await pool.query<{ id: string }>("SELECT id FROM usage.usage_events");
    expect(rows).toHaveLength(1);
    await settle(rows[0]?.id as string, "10", { workItem: newIssue });
    await refresh();

    // El comentario de la PR anterior conserva su cifra: en la pasada y al pedirlo por su id.
    const writes = hub.writes();
    await publisher(CUT)(null);
    expect(hub.writes()).toBe(writes + 1);
    expect([...hub.posted.keys()]).toEqual(["c-101", "c-102"]);
    expect(hub.posted.get("c-102")).toContain("9,00 €");
    await publisher(CUT)([pr as Id<"ChangeRequest">]);
    expect(hub.writes()).toBe(writes + 1);
    expect(hub.posted.get("c-101")).toBe(comment);

    // El primer cierre posterior no resta lo borrado.
    now = new Date("2027-02-02T10:00:00Z");
    const adjustments = async (app: TestApp) =>
      (await json<Checklist>(await app.call(token, "GET", "/v1/periods/2027-01/checklist")))
        .adjustments;
    expect(await adjustments(after)).toEqual([]);
    // Con la fecha anterior sí lo restaría: es lo que evita mover la fecha antes de cerrar.
    expect((await adjustments(before)).map((a) => [a.adjustsPeriod, a.costEur])).toEqual([
      ["2026-11", "-15.300000"],
      ["2026-12", "-3.600000"],
    ]);
    await json(await after.call(token, "POST", "/v1/periods/2027-01/close"));
    expect(await snapshotSum("2027-01")).toBe("9.000000");
    const adjusted = await pool.query(
      "SELECT 1 FROM valuation.period_snapshots WHERE period = '2027-01' AND adjusts_period IS NOT NULL",
    );
    expect(adjusted.rows).toEqual([]);
    const january = await json<Report>(
      await after.call(token, "GET", `/v1/reports/clients/${client}?period=2027-01`),
    );
    expect(january.adjustments).toEqual([]);
    // Uno posterior al lanzamiento se reabre como siempre.
    const reopened = await json<Summary>(
      await after.call(token, "POST", "/v1/periods/2027-01/reopen", { reason: "Falta un uso" }),
    );
    expect(reopened).toMatchObject({ status: "open", beforeLaunch: false });
    // Con enero abierto, diciembre vuelve a ser el último cerrado, y aun así no se reabre.
    const last = await after.call(token, "POST", "/v1/periods/2026-12/reopen", { reason: "error" });
    expect(last.status).toBe(409);
    expect(await kept(after)).toEqual(original);
  });
});
