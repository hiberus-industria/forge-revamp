import { describe, expect, it } from "vitest";
import {
  axisDays,
  type CalendarDay,
  canClose,
  closeNote,
  dayList,
  historyRows,
  type PeriodChecklist,
  type PeriodSummary,
  periodHeadline,
  personCells,
  personRows,
  pickPeriod,
  shortNames,
  subscriptionRows,
  warningLines,
  warningText,
} from "./period-close-model.ts";

const summary = (over: Partial<PeriodSummary> = {}): PeriodSummary => ({
  period: "2026-12",
  status: "open",
  snapshotVersion: 0,
  closedAt: null,
  closedBy: null,
  reopenedAt: null,
  reopenedBy: null,
  reopenReason: null,
  target: "2027-01-05",
  closeBlockedBy: null,
  beforeLaunch: false,
  ...over,
});

const checklist = (over: Partial<PeriodChecklist> = {}): PeriodChecklist => ({
  ...summary(),
  undecidedModels: [],
  unvalued: { total: 0, byReason: {} },
  people: [],
  warnings: [],
  subscriptions: [],
  adjustments: [],
  ...over,
});

const person = (name: string, confirmed: string[], unconfirmed: string[] = []) => ({
  personId: `id-${name}`,
  name,
  confirmed,
  unconfirmed,
});

// Diciembre de 2026: el 1 es martes; festivos el 8 y el 25.
const CAL: CalendarDay[] = Array.from({ length: 31 }, (_, i) => {
  const day = `2026-12-${String(i + 1).padStart(2, "0")}`;
  const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  const holiday = i + 1 === 8 || i + 1 === 25;
  return {
    day,
    hours: weekday >= 5 || holiday ? 0 : weekday === 4 ? 7 : 8.5,
    kind: holiday ? "holiday" : weekday >= 5 ? "off" : "regular",
  };
});

describe("pickPeriod", () => {
  it("abre el mes abierto más antiguo que ya terminó", () => {
    expect(
      pickPeriod([
        summary({ period: "2027-02", closeBlockedBy: "not_finished" }),
        summary({ period: "2027-01", closeBlockedBy: "previous_open" }),
        summary({ period: "2026-12", closeBlockedBy: "blocked" }),
      ]),
    ).toBe("2026-12");
  });

  it("sin mes por cerrar, el último cerrado", () => {
    expect(
      pickPeriod([
        summary({ period: "2027-01", closeBlockedBy: "not_finished" }),
        summary({ period: "2026-12", status: "closed", snapshotVersion: 1 }),
      ]),
    ).toBe("2026-12");
  });

  it("sin meses cerrados, el mes en curso", () => {
    expect(pickPeriod([summary({ closeBlockedBy: "not_finished" })])).toBe("2026-12");
    expect(pickPeriod([])).toBeNull();
  });
});

describe("periodHeadline", () => {
  const pending = [
    person("Pablo Sanz", ["2026-12-01"], ["2026-12-30"]),
    person("Javier Prieto", [], ["2026-12-22", "2026-12-23"]),
  ];

  it("con un modelo sin decidir, dice lo que bloquea y quién tiene días sin confirmar", () => {
    const c = checklist({
      closeBlockedBy: "blocked",
      undecidedModels: [{ aliasId: "a", raw: "gpt-x", toolKind: "copilot_cli", uses: 41 }],
      unvalued: { total: 41, byReason: { model_pending: 41 } },
      people: pending,
    });
    expect(periodHeadline(c, false)).toEqual({
      title: "Diciembre se puede cerrar en cuanto decidas un modelo.",
      lead: "Pablo y Javier tienen tres días sin confirmar.",
    });
    expect(closeNote(c, false)).toBe("Primero, decide el modelo pendiente.");
    expect(canClose(c)).toBe(false);
  });

  it("usos sin valorar por otro motivo también bloquean", () => {
    const c = checklist({
      closeBlockedBy: "blocked",
      unvalued: { total: 3, byReason: { no_fx: 3 } },
    });
    expect(periodHeadline(c, false).title).toBe(
      "Diciembre se puede cerrar en cuanto se valoren 3 usos.",
    );
    expect(closeNote(c, false)).toBe("Primero, hay que valorar todos los usos.");
  });

  it("con días sin confirmar, se puede cerrar y antes enseña cómo queda (D50)", () => {
    const c = checklist({ people: pending });
    expect(periodHeadline(c, false)).toEqual({
      title: "Diciembre se puede cerrar, con tres días sin confirmar.",
      lead: "Son de Pablo y Javier; aún pueden confirmarlos.",
    });
    expect(closeNote(c, false)).toBe("Antes de cerrar, verás cómo queda.");
    expect(periodHeadline(c, true)).toEqual({
      title: "Así quedará diciembre si lo cierras ahora.",
      lead: "Los tres días de Pablo y Javier se quedan como están, sin horas en Redmine.",
    });
    expect(canClose(c)).toBe(true);
  });

  it("todo listo", () => {
    expect(periodHeadline(checklist(), false).title).toBe("Diciembre está listo para cerrar.");
    expect(closeNote(checklist(), false)).toBe("Las cifras de diciembre pasan a ser definitivas.");
  });

  it("el mes en curso se podrá cerrar el día 1 del siguiente", () => {
    const c = checklist({
      closeBlockedBy: "not_finished",
      people: [person("Ana Ruiz", ["2026-12-01"], ["2026-12-02"])],
    });
    expect(periodHeadline(c, false)).toEqual({
      title: "Diciembre se podrá cerrar a partir del 1 de enero.",
      lead: "Ana tiene un día sin confirmar.",
    });
    expect(closeNote(c, false)).toBe("Diciembre aún no ha terminado.");
  });

  it("cerrado: el total de sus suscripciones", () => {
    const c = checklist({
      status: "closed",
      snapshotVersion: 1,
      subscriptions: [
        {
          subscriptionId: "s1",
          code: "c",
          name: "Claude Enterprise",
          unit: "usd",
          units: "2434.000000",
          costUsd: "2434.000000",
          costEur: "2317.180000",
          events: 900,
          unpricedEvents: 0,
        },
        {
          subscriptionId: "s2",
          code: "p",
          name: "Copilot",
          unit: "credits",
          units: "27985.000000",
          costUsd: "279.850000",
          costEur: "266.410000",
          events: 300,
          unpricedEvents: 38,
        },
      ],
    });
    expect(periodHeadline(c, false)).toEqual({
      title: "Diciembre está cerrado.",
      lead: "2.583,59\u00a0€ de IA en dos suscripciones. Ya puedes preparar los informes.",
    });
  });
});

describe("tira de días", () => {
  it("tinta, rayado, raya baja y en blanco; lo futuro en blanco", () => {
    const cells = personCells({
      period: "2026-12",
      person: { confirmed: ["2026-12-01", "2026-12-05"], unconfirmed: ["2026-12-02"] },
      calendar: CAL,
      today: "2026-12-10",
      hollow: false,
    });
    expect(cells).toHaveLength(31);
    expect(cells.slice(0, 8).map((c) => c.kind)).toEqual([
      "confirmed", // martes 1
      "unconfirmed", // miércoles 2
      "idle", // jueves 3
      "idle", // viernes 4
      "confirmed", // sábado 5 con uso
      "blank", // domingo 6
      "idle", // lunes 7
      "blank", // festivo 8
    ]);
    expect(cells[10]?.kind).toBe("blank"); // el 11, futuro
  });

  it("al cerrar, lo sin confirmar pasa a cuadro hueco", () => {
    const cells = personCells({
      period: "2026-12",
      person: { confirmed: [], unconfirmed: ["2026-12-02"] },
      calendar: CAL,
      today: "2027-01-02",
      hollow: true,
    });
    expect(cells[1]?.kind).toBe("hollow");
  });

  it("febrero deja en blanco las celdas que sobran", () => {
    const cells = personCells({
      period: "2027-02",
      person: { confirmed: [], unconfirmed: [] },
      calendar: [],
      today: "2027-03-02",
      hollow: false,
    });
    expect(cells[25]?.kind).toBe("idle"); // viernes 26: sin calendario, de lunes a viernes
    expect(cells[27]?.kind).toBe("blank"); // domingo 28
    expect(cells.slice(28).every((c) => c.kind === "blank")).toBe(true);
  });

  it("el eje numera el 1 y los lunes y marca hoy", () => {
    const axis = axisDays("2026-12", CAL, "2026-12-21");
    expect(axis[0]).toMatchObject({ label: "1", off: false });
    expect(axis[6]).toMatchObject({ label: "lun 7" });
    expect(axis[7]).toMatchObject({ off: true });
    expect(axis[20]).toMatchObject({ label: "lun 21", today: true });
  });
});

describe("personRows", () => {
  const c = checklist({
    people: [
      person("Javier Prieto", ["2026-12-01"], ["2026-12-23", "2026-12-22"]),
      person("Ana Ruiz", ["2026-12-01"]),
    ],
    warnings: [
      {
        kind: "offline",
        personId: "id-Ana Ruiz",
        personName: "Ana Ruiz",
        deviceLabel: "Portátil Windows",
        toolKind: null,
        since: "2026-12-15T09:00:00Z",
      },
      {
        kind: "missing_calls",
        personId: "id-Diego Romero",
        personName: "Diego Romero",
        deviceLabel: "WSL",
        toolKind: "opencode",
        since: "2026-11-28T09:00:00Z",
      },
    ],
  });

  it("los días que faltan en rojo y los avisos en grafito, con quien solo tiene un aviso", () => {
    const rows = personRows({ checklist: c, calendar: CAL, today: "2027-01-02", armed: false });
    expect(rows.map((r) => r.name)).toEqual(["Javier Prieto", "Ana Ruiz", "Diego Romero"]);
    expect(rows[0]?.count).toBe("1 de 3 días");
    expect(rows[0]?.notes).toEqual([{ text: "Faltan el 22 y el 23.", tone: "red" }]);
    expect(rows[1]?.notes).toEqual([
      { text: "Portátil Windows sin conexión desde el 15.", tone: "graphite", health: true },
    ]);
    expect(rows[2]?.notes[0]?.text).toBe("Faltan llamadas de opencode desde el 28 de noviembre.");
  });

  it("los avisos van por persona (no por nombre) y varios del mismo tipo en una línea", () => {
    const twin = checklist({
      people: [
        person("Marta Gil", ["2026-12-01"], ["2026-12-02"]),
        { ...person("Marta Gil", ["2026-12-01"], ["2026-12-03"]), personId: "otra" },
      ],
      warnings: ["2026-12-15T09:00:00Z", "2026-12-10T09:00:00Z"].map((since, i) => ({
        kind: "offline" as const,
        personId: "otra",
        personName: "Marta Gil",
        deviceLabel: `Equipo ${i}`,
        toolKind: null,
        since,
      })),
    });
    const rows = personRows({ checklist: twin, calendar: CAL, today: "2027-01-02", armed: false });
    expect(rows).toHaveLength(2);
    expect(rows[0]?.notes).toHaveLength(1);
    expect(rows[1]?.notes[1]).toEqual({
      text: "2 dispositivos sin conexión desde el 10.",
      tone: "graphite",
      health: true,
    });
    expect(periodHeadline({ ...twin, closeBlockedBy: "not_finished" }, false).lead).toBe(
      "Marta tiene dos días sin confirmar.",
    );
  });

  it("en la vista previa, la fila se subraya y la nota dice cómo se cierra", () => {
    const rows = personRows({ checklist: c, calendar: CAL, today: "2027-01-02", armed: true });
    expect(rows[0]).toMatchObject({
      selected: true,
      notes: [{ text: "Se cierra sin el 22 y el 23.", tone: "ink" }],
    });
    expect(rows[1]?.selected).toBe(false);
  });

  it("cerrado, la nota queda en grafito", () => {
    const rows = personRows({
      checklist: { ...c, status: "closed", warnings: [] },
      calendar: CAL,
      today: "2027-01-02",
      armed: false,
    });
    expect(rows[0]?.notes).toEqual([
      { text: "Se cerró sin confirmar el 22 y el 23.", tone: "graphite" },
    ]);
  });
});

describe("textos sueltos", () => {
  it("dayList y shortNames", () => {
    expect(dayList(["2026-12-30"])).toBe("el 30");
    expect(dayList(["2026-12-07", "2026-12-03", "2026-12-04"])).toBe("el 3, el 4 y el 7");
    expect(shortNames(["Ana Ruiz", "Ana Gil", "Pablo Sanz"])).toEqual(
      new Map([
        ["Ana Ruiz", "Ana Ruiz"],
        ["Ana Gil", "Ana Gil"],
        ["Pablo Sanz", "Pablo"],
      ]),
    );
  });

  it("avisos de herramientas: una por su nombre; varias del mismo tipo, en una línea", () => {
    const warning = (
      kind: "no_telemetry" | "missing_calls",
      toolKind: string | null,
      since: string,
    ) => ({ kind, personId: "x", personName: "x", deviceLabel: "d", toolKind, since });
    const silent = warning("no_telemetry", "opencode", "2026-12-03T10:00:00Z");
    expect(warningText(silent, "2026-12")).toBe("No llega la telemetría de opencode desde el 3.");
    expect(warningText({ ...silent, toolKind: null }, "2026-12")).toBe(
      "No llega la telemetría de una herramienta desde el 3.",
    );
    expect(
      warningLines(
        [
          warning("missing_calls", "claude_code", "2026-11-28T10:00:00Z"),
          silent,
          warning("no_telemetry", "copilot_cli", "2026-12-01T10:00:00Z"),
        ],
        "2026-12",
      ),
    ).toEqual([
      "No llega la telemetría de 2 herramientas desde el 1.",
      "Faltan llamadas de Claude Code desde el 28 de noviembre.",
    ]);
    // La misma en dos equipos es una: se dice cuál y desde el más antiguo.
    expect(
      warningLines(
        [
          { ...silent, since: "2026-12-10T10:00:00Z", deviceLabel: "PC" },
          { ...silent, deviceLabel: "PC (WSL)" },
        ],
        "2026-12",
      ),
    ).toEqual(["No llega la telemetría de opencode desde el 3."]);
  });
});

describe("subscriptionRows", () => {
  it("euros y dólares, usos sin precio y los ajustes como filas", () => {
    const rows = subscriptionRows(
      checklist({
        subscriptions: [
          {
            subscriptionId: "s2",
            code: "p",
            name: "Copilot",
            unit: "credits",
            units: "27985.000000",
            costUsd: "279.850000",
            costEur: "266.410000",
            events: 300,
            unpricedEvents: 38,
          },
        ],
        adjustments: [
          {
            adjustsPeriod: "2026-11",
            subscriptionId: "s2",
            code: "p",
            name: "Copilot",
            unit: "credits",
            costUsd: "-3.300000",
            costEur: "-3.120000",
            events: 4,
          },
        ],
      }),
    );
    expect(rows[0]).toMatchObject({
      name: "Copilot",
      meta: "27.985 créditos",
      eur: "266,41\u00a0€",
      usd: "279,85\u00a0$",
      bar: 100,
      note: "38 usos sin precio, a 0\u00a0€.",
    });
    expect(rows[1]).toMatchObject({
      name: "Ajuste de noviembre",
      meta: "Copilot",
      eur: "-3,12\u00a0€",
      adjustment: true,
      note: "4 usos que cambiaron tras cerrar noviembre.",
    });
  });
});

describe("historyRows", () => {
  it("versión, quién lo cerró (o «ti») y la reapertura con su motivo", () => {
    const rows = historyRows(
      [
        summary({ period: "2027-01", closeBlockedBy: "not_finished" }),
        summary({
          period: "2026-12",
          status: "open",
          snapshotVersion: 1,
          closedAt: "2027-01-02T10:00:00Z",
          closedBy: "Marta Gil",
          reopenedAt: "2027-01-03T10:00:00Z",
          reopenedBy: "Marta Gil",
          reopenReason: "Faltaban días de Diego",
        }),
        summary({
          period: "2026-11",
          status: "closed",
          snapshotVersion: 2,
          closedAt: "2026-12-05T10:00:00Z",
          closedBy: "Ana Ruiz",
          reopenedAt: "2026-12-04T10:00:00Z",
          reopenedBy: "Marta Gil",
          reopenReason: "Precio corregido",
        }),
      ],
      "Marta Gil",
      "2027-01-03",
    );
    expect(rows).toEqual([
      {
        period: "2026-12",
        month: "Diciembre de 2026",
        version: "abierto",
        what: "Reabierto el 3 de enero por ti: «Faltaban días de Diego».",
        reports: false,
      },
      {
        period: "2026-11",
        month: "Noviembre de 2026",
        version: "versión 2",
        what: "Cerrado el 5 de diciembre de 2026 por Ana Ruiz. Reabierto el 4 de diciembre de 2026 por ti: «Precio corregido».",
        reports: true,
      },
    ]);
  });
});
