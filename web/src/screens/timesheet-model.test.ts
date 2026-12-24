import { describe, expect, it } from "vitest";
import {
  type AssignTargetItem,
  canConfirm,
  chargeCodeWarning,
  confirmedNote,
  type DaySummary,
  dayStatus,
  defaultDay,
  type Group,
  groupDetail,
  groupLabel,
  keyState,
  type Line,
  lineExportNote,
  lineOrigins,
  monthCells,
  monthNote,
  monthRange,
  type TimesheetDay,
  targetSections,
  toolName,
  type WorkItemLabel,
  workdayNote,
} from "./timesheet-model.ts";

const summary = (day: string, over: Partial<DaySummary> = {}): DaySummary => ({
  day,
  status: "empty",
  uses: 0,
  unresolved: 0,
  minutes: 0,
  workHours: 8.5,
  export: "none",
  ...over,
});

const issue = (over: Partial<WorkItemLabel> = {}): WorkItemLabel => ({
  id: "w1",
  repository: "github.com/hiberus/picking",
  number: 56,
  title: "Pantalla de login",
  state: "open",
  chargeCodeId: null,
  chargeCodeError: null,
  ...over,
});

const line = (over: Partial<Line> = {}): Line => ({
  id: "l1",
  chargeCode: {
    id: "c1",
    number: "4902",
    name: "Diseño de la SPA",
    projectName: "Forge",
    clientName: "Interno",
    usable: true,
  },
  minutesSuggested: 240,
  minutesFinal: null,
  minutes: 240,
  uses: 12,
  costEur: "6.200000",
  origins: [
    {
      source: "work_item",
      workItem: issue(),
      workItemSource: "branch",
      uses: 12,
      costEur: "6.200000",
      manualUsageEventIds: [],
    },
  ],
  export: null,
  ...over,
});

const group = (over: Partial<Group> = {}): Group => ({
  key: "g1",
  kind: "branch",
  repository: "github.com/hiberus/picking",
  branch: "main",
  path: null,
  uses: 2,
  costEur: "0.850000",
  tools: [{ toolKind: "opencode", uses: 2 }],
  usageEventIds: ["u1", "u2"],
  workItems: [],
  ...over,
});

const day = (over: Partial<TimesheetDay> = {}): TimesheetDay => ({
  day: "2026-12-17",
  status: "open",
  confirmedAt: null,
  periodClosed: false,
  version: "v1",
  uses: 14,
  lines: [line()],
  unassigned: { uses: 0, groups: [] },
  export: "none",
  newSinceConfirm: { uses: 0, unresolved: 0 },
  workday: {
    kind: "regular",
    hours: 8.5,
    trackerHours: 0,
    linesMinutes: 240,
    remainingMinutes: 270,
  },
  ...over,
});

it("cada herramienta, por su nombre; una desconocida, tal cual", () => {
  expect(["codex", "copilot_vscode", "kiro"].map(toolName)).toEqual([
    "Codex",
    "Copilot en VS Code",
    "kiro",
  ]);
});

describe("semana y días", () => {
  it("abre en el día pasado sin confirmar más antiguo de la semana; si no hay, hoy", () => {
    const days = [
      summary("2026-12-14", { status: "confirmed" }),
      summary("2026-12-15", { status: "open", uses: 3 }),
      summary("2026-12-16", { status: "open", uses: 2 }),
    ];
    expect(defaultDay("2026-12-17", days)).toBe("2026-12-15");
    expect(defaultDay("2026-12-17", [])).toBe("2026-12-17");
  });
});

describe("líneas y grupos", () => {
  it("de dónde viene cada línea", () => {
    expect(lineOrigins(line())).toBe("Issue #56");
    const manual = line({
      origins: [
        {
          source: "manual",
          workItem: null,
          workItemSource: null,
          uses: 1,
          costEur: "1",
          manualUsageEventIds: ["u"],
        },
        {
          source: "active_context",
          workItem: null,
          workItemSource: null,
          uses: 1,
          costEur: "1",
          manualUsageEventIds: [],
        },
      ],
    });
    expect(lineOrigins(manual)).toBe("A mano; forge use");
  });

  it("grupos «Sin tarea» por rama, carpeta o sin carpeta", () => {
    expect(groupLabel(group())).toBe("main");
    expect(groupDetail(group())).toBe("picking, opencode");
    expect(
      groupLabel(group({ kind: "folder", branch: null, repository: null, path: "~/Descargas" })),
    ).toBe("~/Descargas");
    expect(groupLabel(group({ kind: "none", branch: null, repository: null }))).toBe("Sin carpeta");
  });

  it("D67: el aviso de una issue con campo «Redmine» que no vale", () => {
    expect(chargeCodeWarning(issue({ chargeCodeError: "closed" }))).toBe(
      "la issue #56 no tiene tarea Redmine: su tarea está cerrada",
    );
    expect(chargeCodeWarning(issue())).toContain("la issue #56 no tiene tarea Redmine");
  });
});

describe("jornada, confirmar y envío", () => {
  it("aviso de jornada con lo que ya está en Redmine", () => {
    expect(workdayNote(day(), 240)).toBe(
      "Te faltan 4\u00a0h\u00a030 para tu jornada de 8\u00a0h\u00a030.",
    );
    expect(workdayNote(day({ workday: { ...day().workday, trackerHours: 5 } }), 240)).toBe(
      "Te pasas 0\u00a0h\u00a030 de tu jornada de 8\u00a0h\u00a030. Cuenta 5\u00a0h\u00a000 que ya tienes en Redmine.",
    );
    expect(workdayNote(day({ workday: { ...day().workday, kind: "holiday", hours: 0 } }), 0)).toBe(
      "Festivo: no hay jornada.",
    );
  });

  it("no se confirma con usos «Sin tarea», sin usos ni con el mes cerrado", () => {
    expect(canConfirm(day())).toBe(true);
    expect(canConfirm(day({ unassigned: { uses: 2, groups: [group()] } }))).toBe(false);
    expect(canConfirm(day({ uses: 0, lines: [] }))).toBe(false);
    expect(canConfirm(day({ periodClosed: true }))).toBe(false);
  });

  it("estado del día y del envío, también sin clave", () => {
    const confirmed = day({ status: "confirmed", export: "pending" });
    expect(dayStatus(confirmed, "missing")).toBe("Confirmado, a la espera de tu clave de Redmine");
    expect(dayStatus(day({ status: "confirmed", export: "sent" }), "ok")).toBe(
      "Confirmado y enviado a Redmine",
    );
    expect(confirmedNote(day({ status: "confirmed", export: "sent" }), "ok")).toBe(
      "4\u00a0h\u00a000 enviadas a Redmine en 1 tarea.",
    );
    const rejected = line({
      export: { status: "failed", errorKind: "rejected", error: "Tarea cerrada", sentAt: null },
    });
    expect(
      confirmedNote(day({ status: "confirmed", export: "failed", lines: [rejected] }), "ok"),
    ).toBe("Redmine no acepta 1 tarea. Reabre el día para corregirla.");
    expect(lineExportNote(rejected.export, "ok")).toEqual({
      rejected: true,
      text: "Redmine no la acepta: Tarea cerrada. Reabre el día para corregirla.",
    });
  });

  it("solo con fallos pasajeros, el envío se repite: nadie ha rechazado nada (D160)", () => {
    const failed = line({
      export: { status: "failed", errorKind: "transient", error: "503", sentAt: null },
    });
    const retrying = day({ status: "confirmed", export: "retrying", lines: [line(), failed] });
    expect(dayStatus(retrying, "ok")).toBe("Confirmado, reintentando el envío a Redmine");
    expect(confirmedNote(retrying, "ok")).toBe(
      "8\u00a0h\u00a000 en 2 tareas. Parte no se pudo enviar: Forge lo reintenta cada hora.",
    );
    expect(lineExportNote(failed.export, "ok")).toEqual({
      rejected: false,
      text: "No se pudo enviar. Forge lo reintenta cada hora.",
    });
  });

  it("sin una clave que valga no se repite nada: el día espera a la clave", () => {
    const failed = line({
      export: { status: "failed", errorKind: "transient", error: "503", sentAt: null },
    });
    const retrying = day({ status: "confirmed", export: "retrying", lines: [failed] });
    for (const key of ["missing", "invalid"] as const) {
      expect(dayStatus(retrying, key)).toBe("Confirmado, a la espera de tu clave de Redmine");
      expect(confirmedNote(retrying, key)).toBe(
        "4\u00a0h\u00a000 en 1 tarea, sin enviar a Redmine.",
      );
      expect(lineExportNote(failed.export, key)).toBeNull();
    }
  });

  it("estado de la clave: sin clave (404), inválida o sin Redmine en el servidor", () => {
    expect(keyState(null, null)).toBe("missing");
    expect(
      keyState(
        { login: "ana", last4: "3f9a", invalid: true, updatedAt: "", lastExportAt: null },
        null,
      ),
    ).toBe("invalid");
    expect(keyState(undefined, "urn:forge:tracker-not-configured")).toBe("unavailable");
    expect(keyState(undefined, null)).toBe("ok");
  });

  it("con Keycloak caído, Horas no dice que falte Redmine ni la clave (D216)", () => {
    expect(keyState(undefined, "urn:forge:identity-unavailable")).toBe("ok");
    expect(keyState(undefined, "about:blank")).toBe("ok");
  });
});

describe("tira del mes", () => {
  it("un envío que se repite es un día confirmado más; solo lo rechazado se marca", () => {
    const days = (["pending", "retrying", "failed"] as const).map((e, i) =>
      summary(`2026-12-1${4 + i}`, { status: "confirmed", export: e }),
    );
    expect(monthCells(days, "2026-12-20").map((c) => [c.kind, c.label])).toEqual([
      ["confirmed", "lunes 14, confirmado"],
      ["confirmed", "martes 15, confirmado"],
      ["failed", "miércoles 16, confirmado, Redmine no aceptó parte de las horas"],
    ]);
  });

  it("confirmado, pendiente, sin uso, sin jornada y futuro", () => {
    const days = [
      summary("2026-12-14", { status: "confirmed", export: "sent" }),
      summary("2026-12-15", { status: "open", uses: 3 }),
      summary("2026-12-16"),
      summary("2026-12-19", { workHours: 0 }),
      summary("2026-12-21"),
    ];
    expect(monthCells(days, "2026-12-20").map((c) => c.kind)).toEqual([
      "confirmed",
      "pending",
      "idle",
      "off",
      "future",
    ]);
    expect(monthNote(days, "2026-12-20")).toBe("1 día confirmado. Falta confirmar el 15.");
    expect(monthRange("2026-12-17")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });
});

describe("selector de «Asignar»", () => {
  const task: AssignTargetItem = {
    kind: "charge_code",
    id: "c1",
    number: "4902",
    name: "Diseño de la SPA",
    projectName: "Forge",
    clientName: "Interno",
    usable: true,
  };
  const orphan: AssignTargetItem = { kind: "work_item", chargeCode: null, ...issue() };

  it("recientes primero, sin repetir las asignadas; con búsqueda, solo resultados", () => {
    const sections = targetSections({ recent: [task], assigned: [task, orphan], results: [] }, "");
    expect(sections.map((s) => [s.label, s.options.map((o) => o.title)])).toEqual([
      ["Usadas estos días", ["#4902 Diseño de la SPA"]],
      ["Tus tareas abiertas en Redmine", ["Issue #56 Pantalla de login"]],
    ]);
    expect(sections[1]?.options[0]?.warning).toContain("no tiene tarea Redmine");
    expect(
      targetSections({ recent: [task], assigned: [], results: [orphan] }, "56")[0]?.label,
    ).toBe("Resultados");
  });
});
