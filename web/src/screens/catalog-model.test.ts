import { describe, expect, it } from "vitest";
import type { IsoDay } from "../locale.ts";
import {
  aliasAnswer,
  aliasNote,
  blockedPeriod,
  type Candidate,
  type Client,
  candidateMeta,
  catalogHeadline,
  formatIsoDay,
  formatUsd,
  isOpenCandidate,
  type ModelAlias,
  matchesCandidate,
  monthBlockedByModels,
  type Project,
  parseUnitPrice,
  projectGroups,
  type Subscription,
  sortClients,
  subscriptionOrigin,
  subscriptionPrice,
  syncedAgo,
  UNPRICED_NOTE,
} from "./catalog-model.ts";
import type { PeriodSummary } from "./period-close-model.ts";

const candidate: Candidate = {
  redmineProjectId: 412,
  name: "VW · Picking",
  identifier: "vw-picking",
  lastSeenAt: "2026-12-11T10:00:00Z",
  dismissed: false,
  projectId: null,
  lastHoursOn: "2026-12-09",
  recentHours: true,
};

const client = (id: string, name: string): Client => ({
  id,
  name,
  internal: false,
  archived: false,
  projects: 0,
});

const project = (id: string, clientId: string, name: string, archived: boolean): Project => ({
  id,
  clientId,
  name,
  redmineProjectId: 1,
  archived,
  redmineClosed: false,
  openChargeCodes: 0,
  members: 0,
});

const copilot: Subscription = {
  id: "s1",
  code: "copilot",
  name: "Copilot",
  unit: "credits",
  paidByCompany: true,
  fallbackPriceProvider: "github-copilot",
  currentUnitPriceUsd: "0.01",
  unitPrices: [{ validFrom: "2026-06-01", unitPriceUsd: "0.01" }],
};

const pending: ModelAlias = {
  id: "a1",
  raw: "copilot-nes-pandia-25",
  toolKind: null,
  status: "pending",
  model: null,
  suggestion: null,
  unvaluedUses: 0,
};

describe("Catálogo", () => {
  it("el título cuenta lo que espera una decisión", () => {
    expect(catalogHeadline({ projects: 0, models: 0 })).toBe("Nada por decidir");
    expect(catalogHeadline({ projects: 0, models: 1 })).toBe("Una cosa por decidir");
    expect(catalogHeadline({ projects: 2, models: 1 })).toBe("Tres cosas por decidir");
    expect(catalogHeadline({ projects: 12, models: 0 })).toBe("12 cosas por decidir");
  });

  it("un candidato está por decidir si tiene horas recientes y no está descartado (D148)", () => {
    expect(isOpenCandidate(candidate)).toBe(true);
    expect(isOpenCandidate({ ...candidate, dismissed: true })).toBe(false);
    expect(isOpenCandidate({ ...candidate, recentHours: false })).toBe(false);
  });

  it("debajo del nombre, su número de Redmine y sus últimas horas", () => {
    expect(candidateMeta(candidate)).toBe("Redmine #412, horas el 9 de diciembre");
    expect(candidateMeta({ ...candidate, lastHoursOn: null })).toBe(
      "Redmine #412, sin horas recientes",
    );
    expect(candidateMeta({ ...candidate, dismissed: true })).toBe("Redmine #412, descartado");
  });

  it("la última sincronización, en relativo", () => {
    const now = new Date("2026-12-11T12:00:00Z");
    expect(syncedAgo(null, now)).toBe("Sin sincronizar con Redmine");
    expect(syncedAgo("2026-12-11T11:59:40Z", now)).toBe("Sincronizado con Redmine hace un momento");
    expect(syncedAgo("2026-12-11T11:35:00Z", now)).toBe("Sincronizado con Redmine hace 25 min");
    expect(syncedAgo("2026-12-11T10:00:00Z", now)).toBe("Sincronizado con Redmine hace 2 h");
    expect(syncedAgo("2026-12-09T23:30:00Z", now)).toBe(
      "Sincronizado con Redmine el 10 de diciembre",
    );
  });

  it("proyectos por cliente: clientes activos por nombre, archivados al final de su grupo", () => {
    const groups = projectGroups(
      [client("c2", "Ferroluz"), client("c1", "Talleres Ebro"), client("c3", "Vacío")],
      [
        project("p1", "c1", "Portal", false),
        project("p2", "c2", "Gemelo", true),
        project("p3", "c2", "App", false),
      ],
    );
    expect(groups.map((g) => [g.client.name, g.projects.map((p) => p.name)])).toEqual([
      ["Ferroluz", ["App", "Gemelo"]],
      ["Talleres Ebro", ["Portal"]],
    ]);
  });

  it("clientes activos primero y archivados al final", () => {
    const sorted = sortClients([
      { ...client("a", "Aceros"), archived: true },
      client("b", "Ebro"),
      client("c", "Bilbao"),
    ]);
    expect(sorted.map((c) => c.name)).toEqual(["Bilbao", "Ebro", "Aceros"]);
  });

  it("busca candidatos por nombre sin tildes, identificador o número", () => {
    expect(matchesCandidate(candidate, "picking")).toBe(true);
    expect(matchesCandidate({ ...candidate, name: "Telemetría" }, "telemetria")).toBe(true);
    expect(matchesCandidate(candidate, "#412")).toBe(true);
    expect(matchesCandidate(candidate, "vw-pick")).toBe(true);
    expect(matchesCandidate(candidate, "grúas")).toBe(false);
    expect(matchesCandidate(candidate, "  ")).toBe(true);
  });

  it("el efecto de un modelo por decidir cuenta sus usos sin valorar (D144)", () => {
    expect(aliasNote(pending)).toBe("Sus usos esperan para valorarse.");
    expect(aliasNote({ ...pending, unvaluedUses: 1 })).toBe("1 uso sin valorar.");
    expect(aliasNote({ ...pending, unvaluedUses: 1234 })).toBe("1.234 usos sin valorar.");
  });

  it("dólares en es-ES con el símbolo detrás", () => {
    expect(formatUsd("0.01")).toBe("0,01 $");
    expect(formatUsd("0.012")).toBe("0,012 $");
    expect(formatUsd("1234.5")).toBe("1.234,50 $");
  });

  it("acepta el precio con coma o con punto, positivo y con hasta 6 decimales", () => {
    expect(parseUnitPrice("0,012")).toBe("0.012");
    expect(parseUnitPrice(" 0.01 ")).toBe("0.01");
    expect(parseUnitPrice("0")).toBeNull();
    expect(parseUnitPrice("0,0000001")).toBeNull();
    expect(parseUnitPrice("1.234,5")).toBeNull();
    expect(parseUnitPrice("")).toBeNull();
  });

  it("fechas en español", () => {
    expect(formatIsoDay("2026-06-01")).toBe("1 de junio de 2026");
  });

  it("precio y origen de cada suscripción", () => {
    expect(subscriptionPrice(copilot)).toBe("0,01 $ por crédito");
    expect(subscriptionOrigin(copilot)).toBe("manual, desde el 1 de junio de 2026");
    const claude: Subscription = {
      ...copilot,
      unit: "usd",
      fallbackPriceProvider: null,
      currentUnitPriceUsd: null,
      unitPrices: [],
    };
    expect(subscriptionPrice(claude)).toBe("Tarifa API del modelo");
    expect(subscriptionOrigin(claude)).toBe("models.dev, cada día");
    expect(subscriptionPrice({ ...claude, fallbackPriceProvider: "tensorx" })).toBe(
      "Lo que reporta la herramienta o la tarifa de tensorx",
    );
    // Codex de terminal: 0 € para Hiberus, no la tarifa API (D213).
    const codex: Subscription = { ...claude, name: "Codex", paidByCompany: false };
    expect(subscriptionPrice(codex)).toBe("0\u00a0€: la paga cada persona");
    expect(subscriptionOrigin(codex)).toBe("—");
  });

  it("«Sin precio» no dice que quede sin coste si la herramienta lo reporta (D103)", () => {
    expect(UNPRICED_NOTE).toBe("Sin tarifa API; sin coste si la herramienta no lo reporta.");
    expect(aliasNote({ ...pending, status: "unpriced" })).toBe(UNPRICED_NOTE);
  });

  it("los modelos impiden cerrar el mes bloqueado por ellos o, si no hay, el mes en curso", () => {
    const month = (
      period: string,
      closeBlockedBy: PeriodSummary["closeBlockedBy"],
    ): PeriodSummary => ({
      period,
      status: "open",
      snapshotVersion: 0,
      closedAt: null,
      closedBy: null,
      reopenedAt: null,
      reopenedBy: null,
      reopenReason: null,
      target: null,
      closeBlockedBy,
      beforeLaunch: false,
    });
    const today = "2027-02-03" as IsoDay;
    const periods = [
      month("2027-02", "not_finished"),
      month("2027-01", "previous_open"),
      month("2026-12", "blocked"),
    ];
    const model = { aliasId: "a1", raw: "gpt-x", toolKind: null, uses: 3 };
    expect(blockedPeriod(periods)).toBe("2026-12");
    expect(monthBlockedByModels(periods, { undecidedModels: [model] }, today)).toBe("diciembre");
    // Bloqueado por otros usos sin valorar: los modelos son de este mes.
    expect(monthBlockedByModels(periods, { undecidedModels: [] }, today)).toBe("febrero");
    expect(monthBlockedByModels(periods.slice(0, 1), undefined, today)).toBe("febrero");
    // Sin haberlo leído no se nombra ninguno (D220).
    expect(monthBlockedByModels(undefined, undefined, today)).toBeNull();
    expect(monthBlockedByModels(periods, undefined, today)).toBeNull();
  });

  it("la respuesta en tinta cuando está decidido", () => {
    expect(aliasAnswer({ ...pending, status: "unpriced" })).toBe("Sin precio");
    expect(
      aliasAnswer({
        ...pending,
        status: "confirmed",
        model: { id: "microsoft/mai-code-2-flash", displayName: "MAI Code 2 Flash" },
      }),
    ).toBe("MAI Code 2 Flash");
  });
});
