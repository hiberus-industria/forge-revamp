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
  tabMark,
  targetSections,
  type WorkItemLabel,
  weekTabs,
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

describe("semana y días", () => {
  it("de lunes a viernes; el fin de semana solo si tiene uso", () => {
    const tabs = weekTabs("2026-12-14", [summary("2026-12-19", { status: "open", uses: 3 })]);
    expect(tabs).toEqual([
      "2026-12-14",
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
      "2026-12-18",
      "2026-12-19",
    ]);
  });

  it("abre en el día pasado sin confirmar más antiguo de la semana; si no hay, hoy", () => {
    const days = [
      summary("2026-12-14", { status: "confirmed" }),
      summary("2026-12-15", { status: "open", uses: 3 }),
      summary("2026-12-16", { status: "open", uses: 2 }),
    ];
    expect(defaultDay("2026-12-17", days)).toBe("2026-12-15");
    expect(defaultDay("2026-12-17", [])).toBe("2026-12-17");
  });

  it("la pestaña marca ✓, «sin confirmar» y el envío rechazado", () => {
    expect(
      tabMark(summary("2026-12-14", { status: "confirmed", export: "sent" }), "2026-12-17")?.text,
    ).toBe("✓");
    expect(
      tabMark(summary("2026-12-14", { status: "confirmed", export: "failed" }), "2026-12-17"),
    ).toMatchObject({
      text: "envío fallido",
      pending: true,
    });
    expect(tabMark(summary("2026-12-16", { status: "open", uses: 1 }), "2026-12-17")?.pending).toBe(
      true,
    );
    expect(tabMark(summary("2026-12-17", { status: "open", uses: 1 }), "2026-12-17")?.pending).toBe(
      false,
    );
    expect(tabMark(summary("2026-12-18"), "2026-12-17")).toBeNull();
  });
});

describe("líneas y grupos", () => {
  it("de dónde viene cada línea", () => {
    expect(lineOrigins(line())).toBe("Por la issue #56");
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
    expect(lineOrigins(manual)).toBe("Asignado a mano; Con forge use");
  });

  it("grupos «Sin tarea» por rama, carpeta o sin carpeta", () => {
    expect(groupLabel(group())).toBe("main");
    expect(groupDetail(group())).toBe("picking, opencode, 2 llamadas");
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
    expect(dayStatus(confirmed, "missing")).toBe(
      "Confirmado. Las horas esperan a tu clave de Redmine.",
    );
    expect(dayStatus(day({ status: "confirmed", export: "sent" }), "ok")).toBe(
      "Confirmado y enviado a Redmine.",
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
    expect(lineExportNote(rejected.export)).toBe(
      "Redmine no la acepta: Tarea cerrada. Reabre el día para corregirla.",
    );
  });

  it("estado de la clave: sin clave (404), inválida o sin Redmine en el servidor", () => {
    expect(keyState(null, 404)).toBe("missing");
    expect(
      keyState(
        { login: "ana", last4: "3f9a", invalid: true, updatedAt: "", lastExportAt: null },
        null,
      ),
    ).toBe("invalid");
    expect(keyState(null, 503)).toBe("unavailable");
    expect(keyState(undefined, null)).toBe("ok");
  });
});

describe("tira del mes", () => {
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
