// ACL de Redmine (04 § ACL de Redmine) con fixtures anonimizados: traducción con lista blanca de
// campos (D4), paginación completa, estados cerrados, errores por código HTTP y `Retry-After`.
import { describe, expect, it } from "vitest";
import { redmineAccounts, redmineTracker } from "../../src/integrations/redmine/client.ts";
import {
  translateCurrentUser,
  translateIssues,
  translateTimeEntries,
} from "../../src/integrations/redmine/translator.ts";
import type { Day } from "../../src/shared/kernel/index.ts";
import { ANA_KEY, fakeRedmineFetch, fakeRedmineState } from "../support/fake-redmine.ts";
import { readFixture } from "../support/pricing.ts";

const BASE = "https://redmine.test";
const fixture = (name: string): unknown => JSON.parse(readFixture(`redmine/__fixtures__/${name}`));
const noSleep = async () => {};

const tracker = (state = fakeRedmineState(), pageSize?: number) => ({
  state,
  session: redmineTracker({
    baseUrl: BASE,
    fetch: fakeRedmineFetch(state, pageSize ? { pageSize } : {}),
    sleep: noSleep,
  }).session(ANA_KEY),
});

describe("traductor", () => {
  it("users/current: id, login y email tal cual", () => {
    expect(translateCurrentUser(fixture("users-current.json"))).toEqual({
      ok: true,
      value: { userId: 57, login: "ana.garcia", email: "Ana.Garcia@hiberus.com" },
    });
  });

  it("tareas: solo asunto, estado, asignado y horas estimadas; nunca la descripción", () => {
    const result = translateIssues(fixture("issues.json"), new Set([6]));
    if (!result.ok) throw new Error(result.error.reason);
    expect(result.value.items).toEqual([
      {
        externalId: "4521",
        projectExternalId: "412",
        name: "UI/UX",
        closed: false,
        assigneeExternalUser: "57",
        estimatedHours: "120",
      },
      {
        externalId: "4522",
        projectExternalId: "412",
        name: "Análisis inicial",
        closed: true,
        assigneeExternalUser: null,
        estimatedHours: null,
      },
      // Sin `is_closed`: se decide por la lista de estados cerrados.
      {
        externalId: "4523",
        projectExternalId: "412",
        name: "Backend",
        closed: true,
        assigneeExternalUser: null,
        estimatedHours: "40.5",
      },
    ]);
    expect(JSON.stringify(result.value)).not.toContain("Forge no lee");
  });

  it("horas: sin comentarios, con o sin tarea", () => {
    const result = translateTimeEntries(fixture("time_entries.json"));
    if (!result.ok) throw new Error(result.error.reason);
    expect(result.value.items[0]).toEqual({
      externalId: "88001",
      projectExternalId: "412",
      taskExternalId: "4521",
      externalUser: "57",
      day: "2026-12-09",
      hours: "7.50",
    });
    expect(result.value.items[2]?.taskExternalId).toBeNull();
    expect(JSON.stringify(result.value)).not.toContain("[Forge]");
  });

  it("una forma inesperada es un error, no una excepción", () => {
    expect(translateIssues({ issues: [{ id: "x" }] }, new Set()).ok).toBe(false);
  });
});

describe("cliente", () => {
  it("recorre todas las páginas hasta total_count", async () => {
    const { session, state } = tracker(fakeRedmineState(), 2);
    const projects = await session.projects();
    expect(projects.ok && projects.value.map((p) => p.externalId)).toEqual(["412", "418", "433"]);
    expect(state.requests.filter((r) => r.startsWith("/projects.json"))).toHaveLength(2);
  });

  it("las horas propias se piden con la sintaxis de filtros de Redmine (D148)", async () => {
    const { session, state } = tracker();
    const own = await session.ownTimeEntries("2026-12-01" as Day, "2026-12-11" as Day);
    expect(own.ok).toBe(true);
    expect(state.requests.find((r) => r.startsWith("/time_entries.json"))).toContain(
      "set_filter=1&f[]=spent_on&op[spent_on]=><&v[spent_on][]=2026-12-01&v[spent_on][]=2026-12-11&f[]=user_id&op[user_id]==&v[user_id][]=me",
    );
  });

  it("descarta las horas que Redmine devuelva fuera de la ventana", async () => {
    const state = fakeRedmineState();
    state.ignoreFilters = true;
    const { session } = tracker(state);
    const entries = await session.timeEntries("412", "2026-12-01" as Day, "2026-12-11" as Day);
    expect(entries.ok && entries.value.every((e) => e.day >= "2026-12-01")).toBe(true);
    const all = await session.timeEntries("412", "2000-01-01" as Day, "2099-12-31" as Day);
    expect(entries.ok && all.ok && entries.value.length < all.value.length).toBe(true);
  });

  it("los miembros son usuarios: los grupos no cuentan", async () => {
    const members = await tracker().session.members("412");
    expect(members).toEqual({ ok: true, value: ["57", "61"] });
  });

  it("pide la lista de estados solo si alguna tarea no trae is_closed", async () => {
    const { session, state } = tracker();
    const tasks = await session.tasks("412");
    expect(tasks.ok && tasks.value.map((t) => t.closed)).toEqual([false, true, true]);
    expect(state.requests.filter((r) => r.startsWith("/issue_statuses"))).toHaveLength(1);
    expect(state.requests.find((r) => r.startsWith("/issues.json"))).toContain(
      "subproject_id=!*&status_id=*",
    );
  });

  it("una tarea: 404 → gone, 403 → hidden, en otro proyecto → found", async () => {
    const state = fakeRedmineState();
    state.issues.set(4523, (fixture("issue-moved.json") as { issue: never }).issue);
    state.hidden.add(4522);
    const { session } = tracker(state);
    expect(await session.task("9999")).toEqual({ ok: true, value: { kind: "gone" } });
    expect(await session.task("4522")).toEqual({ ok: true, value: { kind: "hidden" } });
    const moved = await session.task("4523");
    expect(moved.ok && moved.value.kind === "found" && moved.value.task.projectExternalId).toBe(
      "433",
    );
  });

  it("401 → unauthorized; 403 → forbidden; 500 → unavailable", async () => {
    const state = fakeRedmineState();
    const other = redmineTracker({ baseUrl: BASE, fetch: fakeRedmineFetch(state) }).session("bad");
    expect(await other.projects()).toEqual({ ok: false, error: { kind: "unauthorized" } });
    const { session } = tracker(state);
    expect(await session.members("999")).toEqual({ ok: false, error: { kind: "forbidden" } });
    state.failures.set("/issues.json", { status: 500, times: 1 });
    expect(await session.tasks("412")).toEqual({
      ok: false,
      error: { kind: "unavailable", reason: "HTTP 500" },
    });
  });

  it("503 con Retry-After corto: espera y repite una vez", async () => {
    const state = fakeRedmineState();
    state.failures.set("/projects.json", { status: 503, retryAfter: "2", times: 1 });
    const waits: number[] = [];
    const session = redmineTracker({
      baseUrl: BASE,
      fetch: fakeRedmineFetch(state),
      sleep: async (ms) => waits.push(ms),
    }).session(ANA_KEY);
    expect((await session.projects()).ok).toBe(true);
    expect(waits).toEqual([2000]);
  });

  it("horas del rango pedido", async () => {
    const entries = await tracker().session.timeEntries(
      "412",
      "2026-12-01" as Day,
      "2026-12-31" as Day,
    );
    expect(entries.ok && entries.value.map((e) => e.externalId)).toEqual(["88001", "88003"]);
  });

  it("users/current: clave rechazada → invalid_key", async () => {
    const accounts = redmineAccounts({
      baseUrl: BASE,
      fetch: fakeRedmineFetch(fakeRedmineState()),
    });
    expect(await accounts.whoAmI("nope")).toEqual({ ok: false, error: { kind: "invalid_key" } });
    const ana = await accounts.whoAmI(ANA_KEY);
    expect(ana.ok && ana.value.userId).toBe(57);
  });
});
