// Equipo (11 § 5.1–5.4, D91, D202–D206): la muestra mínima, los hallazgos y su elección, el trazo
// típico, la herramienta y la persona de cada issue y los umbrales en su límite exacto.
import { describe, expect, it } from "vitest";
import type { PeriodRange } from "../../src/modules/reporting/domain/projects.ts";
import { DEFAULT_THRESHOLDS } from "../../src/modules/reporting/domain/reading-rules.ts";
import {
  type TeamChangeRequest,
  type TeamFilters,
  type TeamSession,
  type TeamUse,
  teamFacets,
  teamSummary,
  typicalOf,
} from "../../src/modules/reporting/domain/team.ts";
import type { WorkUnit } from "../../src/modules/reporting/domain/work-units.ts";
import { type Decimal, type Period, parseDecimal } from "../../src/shared/kernel/index.ts";

const dec = (v: string | number): Decimal => {
  const d = parseDecimal(String(v));
  if (!d) throw new Error(String(v));
  return d;
};
const range = (from: string, to = from): PeriodRange => ({
  from: from as Period,
  to: to as Period,
});
const FEB = range("2027-02");
const JAN = range("2027-01");
const NOW = new Date("2027-02-28T12:00:00Z");
const LAUNCH = new Date("2026-12-15T00:00:00+01:00");
const NO_FILTERS: TeamFilters = { clientId: null, toolKind: null, personId: null };

interface Issue {
  unit: WorkUnit;
  uses: TeamUse[];
}
interface Options extends Partial<Omit<WorkUnit, "costEur">> {
  cost?: string | number;
  /** Días de la rama creada al merge; nulo = sin PR mergeada. */
  days?: number | null;
  uses?: Partial<TeamUse & { cost: string | number }>[];
}

let n = 0;
const issue = (o: Options = {}): Issue => {
  n += 1;
  const { cost = 10, days = 2, uses, ...unit } = o;
  const id = unit.workItemId ?? `w${String(n).padStart(4, "0")}`;
  const closedAt = unit.closedAt ?? new Date("2027-02-10T12:00:00Z");
  const branch = days === null ? null : new Date(closedAt.getTime() - days * 86_400_000);
  return {
    unit: {
      workItemId: id,
      repository: "github.com/hiberus/x",
      number: n,
      title: `Issue ${n}`,
      type: "Feature",
      state: "closed",
      stateReason: "completed",
      closedAt,
      chargeCodeId: null,
      projectId: null,
      clientId: "c1",
      costEur: dec(cost),
      apiCostEur: dec(cost),
      calls: 1,
      firstUseAt: closedAt,
      lastUseAt: closedAt,
      sessions: 1,
      persons: 1,
      compactions: 0,
      userTurns: 4,
      hasInitiator: true,
      cacheRate: 0.8,
      subagentCostEur: dec(0),
      peakContextPct: 40,
      highContextSessions: 0,
      effortDominant: null,
      changeRequests: days === null ? 0 : 1,
      mergedChangeRequests: days === null ? 0 : 1,
      closedUnmerged: 0,
      branchCreatedAt: branch,
      readyAt: null,
      firstReviewAt: null,
      mergedAt: days === null ? null : closedAt,
      additions: null,
      deletions: null,
      changedFiles: null,
      commits: null,
      reviewRounds: 1,
      ciRed: false,
      reopenings: 0,
      forgeMinutes: null,
      redmineHours: null,
      estimatedHours: null,
      ...unit,
    },
    uses: (uses ?? [{}]).map(({ cost: part, ...u }) => ({
      workItemId: id,
      personId: "ana",
      toolKind: "claude_code",
      modelId: "m1",
      modelName: "Sonnet",
      effort: null,
      costEur: dec(part ?? cost),
      calls: 1,
      ...u,
    })),
  };
};
const many = (count: number, o: Options | ((i: number) => Options) = {}): Issue[] =>
  Array.from({ length: count }, (_, i) => issue(typeof o === "function" ? o(i) : o));

const team = (
  issues: Issue[],
  o: {
    range?: PeriodRange;
    previous?: PeriodRange | null;
    filters?: Partial<TeamFilters>;
    sessions?: TeamSession[];
    changeRequests?: TeamChangeRequest[];
    personType?: string | null;
    activePersonIds?: string[];
  } = {},
) =>
  teamSummary({
    units: issues.map((i) => i.unit),
    uses: issues.flatMap((i) => i.uses),
    sessions: o.sessions ?? [],
    changeRequests: o.changeRequests ?? [],
    launch: LAUNCH,
    now: NOW,
    thresholds: DEFAULT_THRESHOLDS,
    range: o.range ?? FEB,
    previous: o.previous ?? null,
    filters: { ...NO_FILTERS, ...o.filters },
    personType: o.personType === undefined ? "Feature" : o.personType,
    activePersonIds: o.activePersonIds ?? [],
  });

/** PR de cada issue, en rojo las primeras `red`. */
const prs = (issues: Issue[], red: number, unmerged = 0): TeamChangeRequest[] => [
  ...issues.map((i, k) => ({
    workItemId: i.unit.workItemId,
    changeRequestId: `pr-${i.unit.workItemId}`,
    ciRed: k < red,
    closedUnmerged: false,
  })),
  ...issues.slice(0, unmerged).map((i) => ({
    workItemId: i.unit.workItemId,
    changeRequestId: `old-${i.unit.workItemId}`,
    ciRed: false,
    closedUnmerged: true,
  })),
];

describe("muestra mínima (invariante 11)", () => {
  it("un tipo con 9 entregadas no tiene referencia; con 10, sí", () => {
    const { types, delivered } = team([...many(10), ...many(9, { type: "Bug", cost: 3 })]);
    expect(delivered).toBe(19);
    expect(types).toMatchObject([
      { type: "Feature", delivered: 10, reference: true, costEur: { median: 10, sample: 10 } },
      { type: "Bug", delivered: 9, reference: false, costEur: { median: null, sample: 9 } },
    ]);
    const bug = types[1];
    expect(bug).toMatchObject({
      durationDays: { median: null },
      reopened: { share: null },
      ciRed: { share: null },
      highContextSessions: null,
      compactions: { median: null },
      mix: [],
      typicalId: null,
    });
  });

  it("cada medida usa su propia muestra (D99): 10 entregadas con 9 PR mergeadas", () => {
    const issues = [...many(9), issue({ days: null })];
    const [t] = team(issues, { changeRequests: prs(issues, 3) }).types;
    expect(t).toMatchObject({
      reference: true,
      costEur: { median: 10 },
      durationDays: { median: null, sample: 9 },
      reviewRounds: { median: null, sample: 9 },
      ciRed: { share: null, sample: 9 },
      reopened: { share: 0, sample: 10 },
    });
  });

  it("solo cuentan las completadas en el periodo (Madrid) y desde el lanzamiento (D99, D179)", () => {
    const issues = [
      issue({ stateReason: "not_planned" }),
      issue({ state: "open", closedAt: null }),
      // Las 23:30 UTC del 31 de enero son ya febrero en Madrid; las del 28 de febrero, marzo.
      issue({ closedAt: new Date("2027-01-31T23:30:00Z") }),
      issue({ closedAt: new Date("2027-02-28T23:30:00Z") }),
    ];
    expect(team(issues).delivered).toBe(1);
    const december = [
      issue({ closedAt: new Date("2026-12-14T12:00:00Z") }),
      issue({ closedAt: new Date("2026-12-15T12:00:00Z") }),
    ];
    expect(team(december, { range: range("2026-12") }).delivered).toBe(1);
  });

  it("ordena los tipos por entregadas y deja «Sin tipo» al final", () => {
    const types = team([
      ...many(3, { type: null }),
      ...many(1, { type: "Task" }),
      ...many(2, { type: "Bug" }),
    ]).types;
    expect(types.map((t) => t.type)).toEqual(["Bug", "Task", null]);
  });
});

describe("las cinco vistas (11 § 5.1)", () => {
  it("marca la subida desde el 25 % justo frente al periodo anterior", () => {
    const with_ = (before: number, now: number) =>
      team(
        [
          ...many(10, { cost: before, closedAt: new Date("2027-01-10T12:00:00Z") }),
          ...many(10, { cost: now }),
        ],
        { previous: JAN },
      ).types[0]?.costEur;
    expect(with_(8, 10)).toMatchObject({ change: 0.25, rise: true });
    expect(with_(2.4, 3)).toMatchObject({ rise: true });
    expect(with_(8, 9.99)).toMatchObject({ rise: false });
    expect(with_(10, 5)).toMatchObject({ change: -0.5, rise: false });
  });

  it("sin 10 en el periodo anterior, o sin periodo con el que comparar (D201), no hay cambio", () => {
    const issues = [
      ...many(9, { cost: 5, closedAt: new Date("2027-01-10T12:00:00Z") }),
      ...many(10),
    ];
    expect(team(issues, { previous: JAN }).types[0]?.costEur.change).toBeNull();
    expect(team(issues, { previous: null }).types[0]?.costEur.change).toBeNull();
  });

  it("CI en rojo y reabiertas, en rojo desde el 10 % justo; sin merge, nunca", () => {
    const issues = many(10, (i) => ({ reopenings: i === 0 ? 2 : 0 }));
    const [t] = team(issues, { changeRequests: prs(issues, 1) }).types;
    expect(t?.ciRed).toEqual({ share: 0.1, sample: 10, red: true });
    expect(t?.reopened).toEqual({ share: 0.1, sample: 10, red: true });
    const eleven = many(11, (i) => ({ reopenings: i === 0 ? 1 : 0 }));
    const [u] = team(eleven, { changeRequests: prs(eleven, 1, 5) }).types;
    expect(u?.reopened.red).toBe(false);
    // 1 de 16 PRs en rojo y 5 cerradas sin merge.
    expect(u?.ciRed).toEqual({ share: 1 / 16, sample: 11, red: false });
    expect(u?.closedUnmerged).toEqual({ share: 5 / 16, sample: 11, red: false });
  });

  it("una PR que cierra dos issues y una sesión de dos issues cuentan una vez", () => {
    const issues = many(10);
    const [a, b] = issues.map((i) => i.unit.workItemId) as [string, string];
    const shared = { changeRequestId: "p", ciRed: true, closedUnmerged: false };
    const session = { rootSessionId: "s", personId: "ana", highContext: true };
    const [t] = team(issues, {
      changeRequests: [
        ...prs(issues.slice(2), 0),
        { ...shared, workItemId: a },
        { ...shared, workItemId: b },
      ],
      sessions: [
        { ...session, workItemId: a },
        { ...session, workItemId: b },
        { ...session, rootSessionId: "t", workItemId: b, highContext: false },
      ],
    }).types;
    expect(t?.ciRed.share).toBe(1 / 9);
    expect(t?.highContextSessions).toBe(1);
  });

  it("reparte el coste por modelo y esfuerzo, de más a menos", () => {
    const [t] = team(
      many(10, {
        cost: 10,
        uses: [
          { cost: 1, modelId: "m2", modelName: "GPT", effort: "low" },
          { cost: 6, effort: "high" },
          { cost: 3, effort: null },
        ],
      }),
    ).types;
    expect(t?.mix.map((m) => [m.modelName, m.effort, m.share])).toEqual([
      ["Sonnet", "high", 0.6],
      ["Sonnet", null, 0.3],
      ["GPT", "low", 0.1],
    ]);
  });
});

describe("herramienta de una issue (D202, D206)", () => {
  /** 7 € con Claude Code y 3 € con opencode. */
  const both = { cost: 10, uses: [{ cost: 7 }, { cost: 3, toolKind: "opencode" }] };

  it("cuenta una vez, en la de más coste, y su coste se reparte", () => {
    const issues = many(10, both);
    const { tools } = team(issues, { changeRequests: prs(issues, 2) });
    expect(tools).toMatchObject([
      {
        toolKind: "claude_code",
        issues: 10,
        costEur: { median: 7, sample: 10 },
        reviewRounds: { median: 1, sample: 10 },
        ciRed: { share: 0.2 },
      },
      {
        toolKind: "opencode",
        issues: 0,
        costEur: { median: 3, sample: 10 },
        reviewRounds: { median: null, sample: 0 },
        ciRed: { share: null },
        reopened: { share: null },
      },
    ]);
  });

  it("el filtro elige las issues de su herramienta dominante, con su coste entero", () => {
    const issues = [
      ...many(10, both),
      ...many(2, { cost: 4, uses: [{ cost: 4, toolKind: "opencode" }] }),
    ];
    const claude = team(issues, { filters: { toolKind: "claude_code" } });
    expect(claude.types).toMatchObject([{ delivered: 10, costEur: { median: 10 } }]);
    expect(team(issues, { filters: { toolKind: "opencode" } }).delivered).toBe(2);
  });

  it("filtra por cliente y la barra ofrece lo del periodo sin filtros", () => {
    const issues = [...many(2), issue({ clientId: "c2" }), issue({ clientId: null })];
    expect(team(issues, { filters: { clientId: "c2" } }).delivered).toBe(1);
    const facets = teamFacets(
      {
        units: issues.map((i) => i.unit),
        uses: issues.flatMap((i) => i.uses),
        sessions: [],
        changeRequests: [],
        launch: LAUNCH,
        now: NOW,
        thresholds: DEFAULT_THRESHOLDS,
      },
      FEB,
    );
    expect(facets).toEqual({
      clientIds: ["c1", "c2"],
      toolKinds: ["claude_code"],
      personIds: ["ana"],
    });
  });
});

describe("hallazgos (11 § 5.2, D204, D205)", () => {
  const full = (count: number, cost: number, o: Options = {}) =>
    many(count, { cost, highContextSessions: 1, peakContextPct: 85, ...o });

  it("un grupo de 9 issues no se evalúa; con 10, sí", () => {
    expect(team([...full(9, 20), ...many(12)]).findings).toEqual([]);
    const [f] = team([...full(10, 21, { reviewRounds: 2 }), ...many(12)]).findings;
    expect(f).toMatchObject({
      rule: "full_context",
      type: "Feature",
      ratio: 2.1,
      group: { issues: 10, medianCostEur: 21, reviewRounds: 2 },
      rest: { issues: 12, medianCostEur: 10, reviewRounds: 1 },
    });
  });

  it("entre dos válidos gana el de mayor efecto, también a la baja", () => {
    const effort = (level: string, cost: number) =>
      many(10, { type: "Bug", cost, effortDominant: level });
    const up = [...full(10, 13), ...many(10)];
    expect(
      team([...up, ...effort("max", 20), ...effort("medium", 10)]).findings.map((f) => f.rule),
    ).toEqual(["effort", "full_context"]);
    expect(
      team([...up, ...effort("high", 12), ...effort("low", 10)]).findings.map((f) => f.rule),
    ).toEqual(["full_context", "effort"]);
    // 5 frente a 10 (−50 %) pesa más que 13 frente a 10 (+30 %).
    const [first] = team([...up, ...effort("high", 5), ...effort("low", 10)]).findings;
    expect(first).toMatchObject({ rule: "effort", ratio: 0.5 });
  });

  it("de cada hallazgo se queda un solo tipo, el de más efecto", () => {
    const { findings } = team([
      ...full(10, 15),
      ...many(10),
      ...full(10, 30, { type: "Bug" }),
      ...many(10, { type: "Bug" }),
    ]);
    expect(findings).toMatchObject([{ rule: "full_context", type: "Bug", ratio: 3 }]);
  });

  it("el efecto mínimo es el 10 % justo, en los dos sentidos", () => {
    const rules = (cost: number, rest: number) =>
      team([...full(10, cost), ...many(10, { cost: rest })]).findings.length;
    expect(rules(3.3, 3)).toBe(1);
    expect(rules(11, 10)).toBe(1);
    expect(rules(10.9, 10)).toBe(0);
    expect(rules(9, 10)).toBe(1);
    expect(rules(9.1, 10)).toBe(0);
  });

  it("no compara issues sin contexto conocido ni sin esfuerzo", () => {
    const unknown = many(10, { cost: 2, peakContextPct: null });
    expect(team([...full(10, 20), ...unknown]).findings).toEqual([]);
    expect(team([...many(10, { effortDominant: "max", cost: 20 }), ...many(10)]).findings).toEqual(
      [],
    );
  });

  it("la segunda medida necesita su muestra en los dos grupos", () => {
    const [f] = team([...full(10, 20, { days: null }), ...many(10)]).findings;
    expect(f?.group).toMatchObject({ reviewRounds: null, durationDays: null });
    expect(f?.rest).toMatchObject({ reviewRounds: null, durationDays: null });
  });

  it("evolución: el periodo actual frente al anterior, con el coste de cada mes", () => {
    const issues = [
      ...many(10, { cost: 10, closedAt: new Date("2027-01-10T12:00:00Z") }),
      ...many(10, { cost: 8 }),
    ];
    expect(team(issues, { previous: JAN }).findings).toMatchObject([
      {
        rule: "trend",
        ratio: 0.8,
        months: [
          { period: "2027-01", costEur: { median: 10, sample: 10 } },
          { period: "2027-02", costEur: { median: 8, sample: 10 } },
        ],
      },
    ]);
    // Sin periodo comparable (D201), nada.
    expect(team(issues).findings).toEqual([]);
  });

  it("compactaciones: 3 o más en la issue frente a menos", () => {
    const [f] = team([
      ...many(10, { cost: 20, compactions: 3 }),
      ...many(10, { compactions: 2 }),
    ]).findings;
    expect(f).toMatchObject({ rule: "compactions", ratio: 2 });
  });

  it("como mucho tres: el titular y dos hojas", () => {
    const { findings } = team(
      [
        ...many(10, {
          cost: 40,
          compactions: 3,
          highContextSessions: 1,
          effortDominant: "max",
        }),
        ...many(11, { cost: 10, effortDominant: "low" }),
        ...many(10, { cost: 5, closedAt: new Date("2027-01-10T12:00:00Z") }),
      ],
      { previous: JAN },
    );
    // Los tres primeros empatan (4 veces): manda el orden del catálogo.
    expect(findings.map((f) => f.rule)).toEqual(["full_context", "effort", "compactions"]);
  });
});

describe("trazo típico (11 § 5.3)", () => {
  const unit = (id: string, cost: string, closed = "2027-02-10") =>
    issue({ workItemId: id, cost, closedAt: new Date(`${closed}T12:00:00Z`) }).unit;

  it("es la issue más cerca de la mediana de coste", () => {
    expect(typicalOf([unit("a", "1"), unit("b", "9.80"), unit("c", "40")])).toBe("b");
    // Mediana de 1, 4, 9 y 30: 6,5; la más cerca no tiene por qué ser la primera de las centrales.
    expect(typicalOf([unit("a", "1"), unit("b", "4"), unit("c", "9"), unit("d", "30")])).toBe("b");
    expect(typicalOf([])).toBeNull();
  });

  it("si empatan, la más reciente, también con decimales", () => {
    // Con cuatro issues, las dos centrales están siempre igual de lejos de la mediana.
    const units = [
      unit("a", "0.1"),
      unit("b", "1.10", "2027-02-20"),
      unit("c", "2.30", "2027-02-05"),
      unit("d", "9"),
    ];
    expect(typicalOf(units)).toBe("b");
    expect(typicalOf([...units.slice(0, 2), unit("c", "2.30", "2027-02-21"), unit("d", "9")])).toBe(
      "c",
    );
  });
});

describe("por persona (11 § 5.4, D203)", () => {
  it("la issue es de su persona de más coste, con su coste total", () => {
    const shared = {
      cost: 10,
      uses: [{ cost: 6 }, { cost: 4, personId: "bea" }],
    };
    const issues = [...many(10, shared), ...many(3, { uses: [{ personId: "bea" }] })];
    const { persons } = team(issues);
    expect(persons.map((p) => [p.personId, p.delivered, p.reference, p.medianCostEur])).toEqual([
      ["ana", 10, true, 10],
      ["bea", 3, false, null],
    ]);
    expect(persons[1]).toMatchObject({ highContextSessions: null, maxEffortShare: null });
    expect(team(issues, { filters: { personId: "bea" } }).delivered).toBe(3);
    // La tabla no se recorta con el filtro por persona.
    expect(team(issues, { filters: { personId: "bea" } }).persons).toHaveLength(2);
    expect(team(issues, { personType: null }).persons).toEqual([]);
  });

  it("quien ha usado IA sin entregar ninguna sale con 0 y sin cifras (D191)", () => {
    const active = ["ana", "carla"];
    const rows = (issues: Issue[], personType?: null) =>
      team(issues, { activePersonIds: active, ...(personType === null ? { personType } : {}) });
    expect(rows(many(10)).persons.map((p) => [p.personId, p.delivered, p.reference])).toEqual([
      ["ana", 10, true],
      ["carla", 0, false],
    ]);
    // También si nadie ha entregado nada, o si lo entregado es de otro tipo.
    for (const issues of [[], many(3, { type: "Bug" })]) {
      expect(rows(issues).persons).toMatchObject([
        { personId: "ana", delivered: 0, medianCostEur: null, highContextSessions: null },
        { personId: "carla", delivered: 0, medianCostEur: null, highContextSessions: null },
      ]);
    }
    expect(rows(many(10), null).persons).toEqual([]);
  });

  it("en rojo por encima de 1,25× el del equipo; justo en 1,25×, no", () => {
    // 11 de Ana y 12 de Bea: la mediana del equipo es la de Bea.
    const rows = (cost: number, base: number) =>
      team([
        ...many(11, { cost }),
        ...many(12, { cost: base, uses: [{ personId: "bea" }] }),
      ]).persons.map((p) => p.highCost);
    expect(rows(12.5, 10)).toEqual([false, false]);
    expect(rows(4.125, 3.3)).toEqual([false, false]);
    expect(rows(12.51, 10)).toEqual([true, false]);
  });

  it("cuenta sus sesiones con contexto alto (rojo desde 5) y su esfuerzo máximo, no los de otros", () => {
    const issues = many(10, {
      uses: [
        { cost: 6, effort: "high" },
        { cost: 2, effort: "max" },
        { cost: 2, effort: "max", personId: "bea" },
      ],
    });
    const sessions = (mine: number): TeamSession[] =>
      issues.map((i, k) => ({
        workItemId: i.unit.workItemId,
        rootSessionId: `s${k}`,
        personId: k < mine ? "ana" : "bea",
        highContext: true,
      }));
    expect(team(issues, { sessions: sessions(4) }).persons[0]).toMatchObject({
      highContextSessions: 4,
      manyHighContext: false,
      maxEffortShare: 0.25,
    });
    expect(team(issues, { sessions: sessions(5) }).persons[0]?.manyHighContext).toBe(true);
  });
});
