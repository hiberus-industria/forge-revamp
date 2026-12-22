// Equipo (11 § 5–5.4): titular y entradilla de cada hallazgo y de cada vacío, «sin referencia», los
// trazos típicos y las filas de las cinco vistas y de la tabla por persona.
import { describe, expect, it } from "vitest";
import {
  type Finding,
  findingBars,
  findingNote,
  missingText,
  mixTable,
  normalRows,
  personTable,
  type TeamDashboard,
  type TeamPerson,
  type TeamType,
  type Typical,
  teamContext,
  teamLead,
  teamPeriodOptions,
  teamPeriodQuery,
  teamTitle,
  toolTable,
  typeMatrix,
  typicalPair,
  typicalSummary,
} from "./team-model.ts";

/** Las cifras llevan espacios duros; en los textos esperados se escriben normales. */
const plain = (s: string | null | undefined): string => (s ?? "").replace(/\u00a0/g, " ");

const normal = (median: number | null, sample = 12) => ({ median, sample });
const trend = (median: number | null, change: number | null = null, rise = false) => ({
  ...normal(median),
  change,
  rise,
});
const share = (value: number | null, red = false) => ({ share: value, sample: 12, red });

const typical = (o: Partial<Typical> = {}): Typical => ({
  id: "i1",
  repository: "github.com/hiberus/picking",
  number: 142,
  title: "Migrar autenticación",
  costEur: "9.804000",
  durationDays: 4.2,
  reviewRounds: 1,
  sessions: [{ day: "2026-12-09", costEur: "9.804000", highContext: false }],
  milestones: { branchCreatedAt: null, readyAt: null, firstReviewAt: null, mergedAt: null },
  ciRedAt: null,
  ...o,
});

const type = (name: string | null, o: Partial<TeamType> = {}): TeamType => ({
  type: name,
  delivered: 12,
  reference: true,
  costEur: trend(9.8),
  durationDays: trend(4),
  reviewRounds: normal(1.5),
  ciRed: share(0.18, true),
  closedUnmerged: share(0.06),
  reopened: share(0),
  peakContextPct: normal(61),
  highContextSessions: 7,
  compactions: normal(0),
  userTurns: normal(28),
  subagentShare: normal(0.14),
  cacheRate: normal(0.87),
  mix: [],
  typical: typical(),
  ...o,
});
/** Un tipo por debajo de la muestra: la API no da ninguna cifra. */
const short = (name: string | null, delivered: number): TeamType =>
  type(name, {
    delivered,
    reference: false,
    costEur: trend(null),
    durationDays: trend(null),
    reviewRounds: normal(null),
    ciRed: share(null),
    closedUnmerged: share(null),
    reopened: share(null),
    peakContextPct: normal(null),
    highContextSessions: null,
    compactions: normal(null),
    userTurns: normal(null),
    subagentShare: normal(null),
    cacheRate: normal(null),
    typical: null,
  });

const finding = (o: Partial<Finding> = {}): Finding => ({
  rule: "full_context",
  type: "Feature",
  ratio: 2.1,
  group: {
    issues: 10,
    medianCostEur: 20.6,
    reviewRounds: 1.5,
    durationDays: 6,
    typical: typical({ id: "full" }),
  },
  rest: {
    issues: 24,
    medianCostEur: 9.8,
    reviewRounds: 1,
    durationDays: 4,
    typical: typical({ id: "rest" }),
  },
  months: [],
  ...o,
});

const team = (o: Partial<TeamDashboard> = {}): TeamDashboard => ({
  from: "2026-10",
  to: "2026-12",
  today: "2026-12-22",
  status: "open",
  previous: { from: "2026-07", to: "2026-09" },
  minSample: 10,
  delivered: 24,
  facets: { clients: [], toolKinds: [], persons: null },
  findings: [],
  types: [type("Feature")],
  tools: [],
  persons: null,
  ...o,
});
const title = (o: Partial<TeamDashboard>, filtered = false) => plain(teamTitle(team(o), filtered));
const lead = (o: Partial<TeamDashboard>) => plain(teamLead(team(o)));

describe("periodo", () => {
  it("mes en curso, 3 y 6 meses, también cruzando de año", () => {
    const today = { year: 2027, month: 2, day: 3 };
    expect(teamPeriodQuery("month", today)).toBe("2027-02");
    expect(teamPeriodQuery("quarter", today)).toBe("2026-12..2027-02");
    expect(teamPeriodQuery("half", today)).toBe("2026-09..2027-02");
    expect(teamPeriodOptions(today).map((o) => o.label)).toEqual(["Febrero", "3 meses", "6 meses"]);
  });

  it("la línea de contexto dice el periodo y las entregadas", () => {
    expect(teamContext(team({ delivered: 82 }))).toBe(
      "De octubre a diciembre, 82 issues entregadas",
    );
    expect(teamContext(team({ from: "2026-12", delivered: 1 }))).toBe(
      "Diciembre, una issue entregada",
    );
    expect(teamContext(team({ from: "2026-12", delivered: 0 }))).toBe("Diciembre");
  });
});

describe("titular y entradilla de cada hallazgo", () => {
  it("contexto lleno: el coste y, si difieren, las rondas", () => {
    const findings = [finding()];
    expect(title({ findings })).toBe("Las sesiones con el contexto lleno cuestan 2,1 veces más.");
    expect(lead({ findings })).toBe(
      "Las Feature que las tienen pasan por 1,5 rondas de revisión, frente a 1 del resto.",
    );
    const f = finding();
    const same = finding({ group: { ...f.group, reviewRounds: 1 } });
    expect(lead({ findings: [same] })).toBe("20,60 € de mediana, frente a 9,80 € del resto.");
    const none = finding({
      group: { ...f.group, reviewRounds: null },
      rest: { ...f.rest, reviewRounds: null },
    });
    expect(lead({ findings: [none] })).toBe("20,60 € de mediana, frente a 9,80 € del resto.");
  });

  it("esfuerzo: con los días, iguales o no, y con el género del tipo", () => {
    const f = finding({ rule: "effort", type: "Bug", ratio: 1.4 });
    expect(title({ findings: [f] })).toBe(
      "En los Bug, el esfuerzo alto o máximo cuesta 1,4 veces más y tarda 6 días frente a 4 días.",
    );
    const same = { ...f, group: { ...f.group, durationDays: 4.04 } };
    expect(title({ findings: [same] })).toBe(
      "En los Bug, el esfuerzo alto o máximo cuesta 1,4 veces más y tarda lo mismo.",
    );
    expect(lead({ findings: [f] })).toBe(
      "20,60 € de mediana, frente a 9,80 € con esfuerzo medio o bajo.",
    );
    expect(findingNote(f)).toBe(
      "Bug entregados según su esfuerzo dominante, el que se lleva más coste de la issue.",
    );
  });

  it("evolución: a la baja y al alza, frente a un mes o a varios", () => {
    const f = finding({ rule: "trend", ratio: 0.82 });
    expect(title({ findings: [f] })).toBe(
      "Las Feature cuestan un 18 % menos que de julio a septiembre.",
    );
    const november = { from: "2026-11", to: "2026-11" };
    expect(title({ findings: [{ ...f, ratio: 1.3 }], previous: november })).toBe(
      "Las Feature cuestan un 30 % más que en noviembre.",
    );
    expect(lead({ findings: [f], previous: november })).toBe(
      "20,60 € de mediana, frente a 9,80 € en noviembre.",
    );
  });

  it("compactaciones, y a la baja en los demás (D204)", () => {
    expect(title({ findings: [finding({ rule: "compactions", type: null, ratio: 3 })] })).toBe(
      "Las issues sin tipo con muchas compactaciones cuestan 3,0 veces más.",
    );
    expect(title({ findings: [finding({ ratio: 0.8 })] })).toBe(
      "Las sesiones con el contexto lleno cuestan un 20 % menos.",
    );
  });
});

describe("sin hallazgo y sin referencia", () => {
  it("sin hallazgo, lo normal del tipo con más entregadas", () => {
    const types = [short(null, 9), type("Bug", { costEur: trend(3.4), durationDays: trend(1.5) })];
    expect(title({ types })).toBe("Un Bug cuesta 3,40 € de mediana y tarda 1,5 días.");
    expect(lead({ types })).toBe(
      "Ningún grupo de 10 issues o más se separa al menos un 10 % del resto.",
    );
    expect(title({ types: [type("Feature", { durationDays: trend(null) })] })).toBe(
      "Una Feature cuesta 9,80 € de mediana.",
    );
  });

  it("ningún tipo con 10: lo dice y cuál se acerca más", () => {
    const types = [short("Feature", 4), short("Bug", 2)];
    expect(title({ types })).toBe("Aún no hay 10 issues entregadas del mismo tipo para comparar.");
    expect(lead({ types })).toBe("El tipo que más se acerca es Feature, con 4.");
    expect(lead({ types: [short("Feature", 2), short("Bug", 2), short(null, 1)] })).toBe(
      "Los tipos que más se acercan son Feature y Bug, con 2.",
    );
    expect(missingText({ delivered: 4 }, 10)).toBe("Faltan 6.");
    expect(missingText({ delivered: 9 }, 10)).toBe("Falta una.");
  });

  it("sin entregas, con y sin filtros", () => {
    const none = { delivered: 0, types: [] };
    expect(title(none)).toBe("Aún no hay issues entregadas de octubre a diciembre.");
    expect(title({ ...none, from: "2026-12" })).toBe("Aún no hay issues entregadas en diciembre.");
    expect(title(none, true)).toBe("Ninguna issue entregada cumple los filtros.");
    expect(lead(none)).toBe(
      "Una issue cuenta como entregada cuando se cierra como completada en GitHub.",
    );
  });
});

describe("hojas de los hallazgos", () => {
  it("una barra por grupo, con la que nombra el título en tinta", () => {
    const bars = findingBars(finding({ rule: "effort", type: "Bug" }), team());
    expect(bars.map((b) => [b.label, plain(b.cost), plain(b.sub), b.strong])).toEqual([
      [
        "Bug con esfuerzo alto o máximo",
        "20,60 €",
        "10 issues, 6 días de mediana, 1,5 rondas de revisión",
        true,
      ],
      [
        "Bug con esfuerzo medio o bajo",
        "9,80 €",
        "24 issues, 4 días de mediana, 1 ronda de revisión",
        false,
      ],
    ]);
    expect(bars[0]?.width).toBe(1);
  });

  it("evolución: por meses solo si todos tienen referencia; si no, por periodos", () => {
    const month = (period: string, median: number | null) => ({ period, costEur: normal(median) });
    const previous = { from: "2026-11", to: "2026-11" };
    const d = team({ from: "2026-12", previous });
    const full = finding({
      rule: "trend",
      months: [month("2026-11", 10), month("2026-12", 8)],
    });
    expect(findingBars(full, d).map((b) => [b.label, b.width, b.strong])).toEqual([
      ["Noviembre", 1, false],
      ["Diciembre", 0.8, true],
    ]);
    expect(findingNote(full)).toBe("Coste mediano de las Feature entregadas en cada mes.");
    const partial = finding({
      rule: "trend",
      months: [month("2026-11", null), month("2026-12", 8)],
    });
    expect(findingBars(partial, d).map((b) => b.label)).toEqual([
      "Feature en noviembre",
      "Feature en diciembre",
    ]);
    expect(findingNote(partial)).toBe("Coste mediano de las Feature entregadas en cada periodo.");
  });
});

describe("trazos típicos", () => {
  it("la pareja del titular, primero la que no tiene lo que se mira", () => {
    const pair = typicalPair(team({ findings: [finding()] }));
    expect(pair?.title).toBe("Dos Feature típicas, día a día");
    expect(pair?.rows.map((r) => [r.label, r.sub, r.issue.id])).toEqual([
      ["Feature sin contexto lleno", "24 issues", "rest"],
      ["Feature con el contexto lleno", "10 issues", "full"],
    ]);
    expect(typicalPair(team({ findings: [finding({ type: "Bug" })] }))?.title).toBe(
      "Dos Bug típicos, día a día",
    );
    expect(typicalPair(team())).toBeNull();
  });

  it("solo los tipos con referencia tienen issue normal", () => {
    const rows = normalRows(team({ types: [type("Feature"), short("Bug", 3)] }));
    expect(rows.map((r) => [r.label, r.sub])).toEqual([["Feature", "12 entregadas"]]);
  });

  it("el resumen es el de esa issue", () => {
    const text = (o: Partial<Typical>) => plain(typicalSummary(typical(o)));
    expect(text({})).toBe("4 días y 1 ronda de revisión.");
    expect(text({ durationDays: 1.2, reviewRounds: 3 })).toBe("1 día y 3 rondas de revisión.");
    expect(text({ durationDays: 0.2, reviewRounds: 0 })).toBe("Menos de un día, sin revisión.");
    expect(typicalSummary(typical({ durationDays: null, reviewRounds: null }))).toBeNull();
  });
});

describe("las cinco vistas", () => {
  const cells = (row: { cells: readonly { text: string }[] } | undefined) =>
    row?.cells.map((c) => plain(c.text));

  const matrix = (d: TeamDashboard) =>
    typeMatrix(d).groups.flatMap((g) =>
      g.rows.map((r) => [
        r.label,
        ...r.cells.map((c) => plain(c.text) + (c.change ? ` (${plain(c.change.text)})` : "")),
      ]),
    );

  it("por tipo: cada tipo con referencia en su columna y, los demás, cuánto les falta", () => {
    const d = team({
      types: [
        type("Feature", { costEur: trend(9.8, 0.25, true), durationDays: trend(4, -0.18) }),
        type("Bug"),
        short("Task", 9),
        short(null, 2),
      ],
    });
    const m = typeMatrix(d);
    expect(m.types.map((t) => [t.label, t.sub])).toEqual([
      ["Feature", "12 entregadas"],
      ["Bug", "12 entregados"],
    ]);
    expect(m.missing).toBe("Aún sin referencia: Task, 9 de 10; Sin tipo, 2 de 10.");
    expect(m.groups[0]?.rows[0]?.cells[0]?.change?.red).toBe(true);
    expect(matrix(d)).toEqual([
      ["Coste mediano", "9,80 € (+25 % frente a jul–sep)", "9,80 €"],
      ["Ciclo", "4 días (−18 % frente a jul–sep)", "4 días"],
      ["Rondas de revisión", "1,5", "1,5"],
      ["CI en rojo", "18 %", "18 %"],
      ["PR sin merge", "6 %", "6 %"],
      ["Reabiertas", "0 %", "0 %"],
      ["Contexto máximo", "61 %", "61 %"],
      ["Sesiones con contexto alto", "7", "7"],
      ["Compactaciones", "0", "0"],
      ["Turnos", "28", "28"],
      ["Coste en subagentes", "14 %", "14 %"],
      ["Caché", "87 %", "87 %"],
    ]);
    expect(typeMatrix(d).groups[1]?.rows[1]?.cells[0]?.red).toBe(true);
  });

  it("sin periodo comparable (D201), sin variación; una medida sin muestra, «sin referencia»", () => {
    const d = team({
      previous: null,
      types: [type("Feature", { costEur: trend(9.8, 0.25, true), reviewRounds: normal(null) })],
    });
    expect(matrix(d)[0]).toEqual(["Coste mediano", "9,80 €"]);
    expect(matrix(d)[2]).toEqual(["Rondas de revisión", "sin referencia"]);
  });

  it("modelo y esfuerzo: cuatro partes con nombre y «Otros», iguales en todos los tipos", () => {
    const part = (modelName: string | null, effort: string | null, value: number) => ({
      modelId: modelName,
      modelName,
      effort,
      share: value,
    });
    const mix = mixTable(
      team({
        types: [
          type("Feature", {
            mix: [
              part("Sonnet", "high", 0.4),
              part("Sonnet", "max", 0.2),
              part("Sonnet", "medium", 0.2),
              part("GPT", null, 0.1),
              part("Haiku", "low", 0.05),
              part("Opus", "max", 0.03),
              part(null, null, 0.02),
            ],
          }),
          type("Bug", { mix: [part("GPT", null, 1)] }),
        ],
      }),
    );
    expect(mix.legend).toEqual([
      "GPT, sin dato de esfuerzo",
      "Sonnet, alto o máximo",
      "Sonnet, medio o bajo",
      "Haiku, medio o bajo",
      "Otros",
    ]);
    expect(mix.rows[0]?.parts.map((p) => Math.round(p * 100))).toEqual([10, 60, 20, 5, 5]);
    expect(mix.rows.map((r) => plain(r.high))).toEqual(["63 %", "0 %"]);
    expect(plain(mix.rows[1]?.text)).toBe("GPT, sin dato de esfuerzo, 100 %");
  });

  it("por herramienta: sale cuando alguna llega a la muestra", () => {
    const tool = (toolKind: string, issues: number, cost: number | null) => ({
      toolKind,
      issues,
      costEur: normal(cost),
      reviewRounds: normal(issues >= 10 ? 1 : null),
      ciRed: share(issues >= 10 ? 0.14 : null, issues >= 10),
      reopened: share(issues >= 10 ? 0.04 : null),
    });
    const table = toolTable(
      team({ tools: [tool("claude_code", 41, 7.9), tool("opencode", 8, null), tool("x", 0, 3)] }),
    );
    expect(table?.rows.map((r) => [r.label, r.sub])).toEqual([
      ["Claude Code", "41 issues"],
      ["opencode", "8 issues, hacen falta 10"],
      ["x", "en ninguna issue es la de más coste"],
    ]);
    expect(cells(table?.rows[0])).toEqual(["7,90 €", "1", "14 %", "4 %"]);
    expect(cells(table?.rows[2])).toEqual(["3,00 €", ...Array(3).fill("sin referencia")]);
    expect(toolTable(team({ tools: [tool("opencode", 8, null)] }))).toBeNull();
  });
});

describe("por persona", () => {
  it("marca lo que llega de la API en rojo y cuenta aparte a quien no tiene 10", () => {
    const person = (o: Partial<TeamPerson>): TeamPerson => ({
      id: "p1",
      name: "Ana Ruiz",
      delivered: 11,
      reference: true,
      medianCostEur: 12.4,
      durationDays: normal(5),
      reviewRounds: normal(1.5),
      highContextSessions: 7,
      maxEffortShare: 0.11,
      highCost: true,
      manyHighContext: true,
      ...o,
    });
    const table = personTable({
      type: "Feature",
      rows: [
        person({}),
        person({
          id: "p2",
          name: "Marta Gil",
          delivered: 4,
          reference: false,
          medianCostEur: null,
          durationDays: normal(null),
          reviewRounds: normal(null),
          highContextSessions: null,
          maxEffortShare: null,
          highCost: false,
          manyHighContext: false,
        }),
      ],
    });
    expect(table.title).toBe("Feature por persona");
    expect(table.rows[0]?.cells.map((c) => [plain(c.text), c.red])).toEqual([
      ["12,40 €", true],
      ["5", false],
      ["1,5", false],
      ["7", true],
      ["11 %", false],
    ]);
    expect(table.rows).toHaveLength(1);
    expect(table.short).toEqual([{ id: "p2", name: "Marta Gil", n: 4 }]);
  });
});
