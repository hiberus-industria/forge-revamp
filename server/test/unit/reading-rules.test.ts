// Reglas de lectura (11 § 1, § 3 y § 4, P3.4a): lo normal con muestra mínima, issue entregada,
// días naturales y las cuatro notas de la semana, cada una con un caso que la dispara y otro que no.
import { describe, expect, it } from "vitest";
import {
  daysBetween,
  isDelivered,
  issueNote,
  measure,
  median,
  normalOf,
  DEFAULT_THRESHOLDS as T,
  type WeekIssueFacts,
  type WeekSession,
  type WeekTurn,
  weekNotes,
} from "../../src/modules/reporting/domain/reading-rules.ts";
import {
  compareUnit,
  measuresOf,
  typeNormals,
  type WorkUnit,
} from "../../src/modules/reporting/domain/work-units.ts";
import { type Decimal, parseDecimal } from "../../src/shared/kernel/index.ts";

const eur = (s: string): Decimal => parseDecimal(s) as Decimal;

const session = (over: Partial<WeekSession> = {}): WeekSession => ({
  rootSessionId: "s",
  highContext: false,
  peakContextPct: 40,
  durationMs: 3_600_000,
  calls: 5,
  cacheRate: 0.9,
  issueCostEur: eur("1"),
  compactions: 0,
  ...over,
});

const turn = (over: Partial<WeekTurn> = {}): WeekTurn => ({
  calls: 5,
  effort: "medium",
  issueCostEur: eur("1"),
  ...over,
});

const week = (over: Partial<WeekIssueFacts> = {}): WeekIssueFacts => ({
  costEur: eur("10"),
  sessions: [session()],
  turns: [turn()],
  ...over,
});

describe("lo normal (11 § 1, invariante 11)", () => {
  it("mediana con número par e impar", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it("con 9 issues no hay referencia y con 10 sí", () => {
    const nine = Array.from({ length: 9 }, (_, i) => i + 1);
    expect(normalOf(nine, T.minSample)).toEqual({ median: null, sample: 9 });
    expect(normalOf([...nine, 10], T.minSample)).toEqual({ median: 5.5, sample: 10 });
  });

  it("veces lo normal y rojo por encima de 2× (o por debajo de la mitad en la caché)", () => {
    const normal = { median: 10, sample: 10 };
    expect(measure(20, normal, "above", 2)).toMatchObject({ times: 2, red: false });
    expect(measure(20.4, normal, "above", 2)).toMatchObject({ red: true });
    expect(measure(4, normal, "below", 2)).toMatchObject({ red: true });
    expect(measure(30, normal, "none", 2).red).toBe(false);
    expect(measure(30, { median: null, sample: 3 }, "above", 2)).toMatchObject({
      times: null,
      red: false,
    });
  });
});

describe("issue entregada y días (D99, D179, D182)", () => {
  const launch = new Date("2026-12-15T00:00:00Z");
  it("cerrada como completada desde el lanzamiento", () => {
    const closedAt = new Date("2026-12-16T10:00:00Z");
    expect(isDelivered({ state: "closed", stateReason: "completed", closedAt }, launch)).toBe(true);
    expect(isDelivered({ state: "closed", stateReason: "not_planned", closedAt }, launch)).toBe(
      false,
    );
    expect(
      isDelivered(
        { state: "closed", stateReason: "completed", closedAt: new Date("2026-12-10T00:00:00Z") },
        launch,
      ),
    ).toBe(false);
    expect(isDelivered({ state: "open", stateReason: null, closedAt: null }, null)).toBe(false);
  });

  it("días naturales: horas ÷ 24", () => {
    expect(daysBetween(new Date("2026-12-01T10:00:00Z"), new Date("2026-12-03T22:00:00Z"))).toBe(
      2.5,
    );
  });
});

describe("notas de la semana (11 § 4)", () => {
  it("R1 contexto alto: sí con una sesión con contexto alto; con el peso solo desde el 30 %", () => {
    expect(weekNotes(week(), T)).toEqual([]);
    const notes = weekNotes(
      week({
        sessions: [
          session({ highContext: true, peakContextPct: 84.4, issueCostEur: eur("4.6") }),
          session({ rootSessionId: "b" }),
        ],
      }),
      T,
    );
    expect(notes).toEqual([
      {
        rule: "high_context",
        facts: { sessions: 1, durationMs: 3_600_000, peakPct: 84, weightPct: 46 },
      },
    ]);
    const light = weekNotes(
      week({
        sessions: [session({ highContext: true, peakContextPct: 75, issueCostEur: eur("1.6") })],
      }),
      T,
    );
    expect(light[0]).toMatchObject({ rule: "high_context", facts: { weightPct: null } });
  });

  it("R2 muchas compactaciones: 3 en la semana sí, 2 no", () => {
    const two = week({ sessions: [session({ compactions: 2 })] });
    expect(weekNotes(two, T)).toEqual([]);
    const three = week({
      sessions: [session({ compactions: 2 }), session({ rootSessionId: "b", compactions: 1 })],
    });
    expect(weekNotes(three, T)).toEqual([
      { rule: "many_compactions", facts: { compactions: 3, sessions: 2 } },
    ]);
  });

  it("R3 esfuerzo alto en turnos cortos: más del 30 % sí, el 30 % justo no", () => {
    const exact = week({ turns: [turn({ calls: 2, effort: "high", issueCostEur: eur("3") })] });
    expect(weekNotes(exact, T)).toEqual([]);
    const over = week({
      turns: [
        turn({ calls: 1, effort: "max", issueCostEur: eur("2.6") }),
        turn({ calls: 3, effort: "high", issueCostEur: eur("2") }),
        turn({ calls: 4, effort: "max", issueCostEur: eur("5") }), // no es corto
      ],
    });
    expect(weekNotes(over, T)).toEqual([
      {
        rule: "short_high_effort",
        facts: { effort: "max", turns: 2, costEur: eur("4.6"), weightPct: 46 },
      },
    ]);
  });

  it("R4 caché baja: sesión de 10 llamadas con menos del 50 % sí; de 9, no", () => {
    expect(weekNotes(week({ sessions: [session({ calls: 9, cacheRate: 0.2 })] }), T)).toEqual([]);
    expect(weekNotes(week({ sessions: [session({ calls: 10, cacheRate: 0.499 })] }), T)).toEqual([
      { rule: "low_cache", facts: { sessions: 1, cacheRatePct: 50 } },
    ]);
  });

  it("sin coste en la semana no se evalúa", () => {
    expect(
      weekNotes(week({ costEur: eur("0"), sessions: [session({ compactions: 5 })] }), T),
    ).toEqual([]);
  });

  it("la issue muestra la nota de más peso; si empatan, la primera de la tabla", () => {
    const both = week({
      sessions: [
        session({ highContext: true, issueCostEur: eur("2") }),
        session({ rootSessionId: "b", compactions: 3, issueCostEur: eur("6") }),
      ],
    });
    expect(issueNote(both, T)?.rule).toBe("many_compactions");
    const tie = week({
      sessions: [session({ highContext: true, compactions: 3, issueCostEur: eur("5") })],
    });
    expect(issueNote(tie, T)?.rule).toBe("high_context");
    expect(issueNote(week(), T)).toBeNull();
  });
});

const unit = (over: Partial<WorkUnit> = {}): WorkUnit => ({
  workItemId: "w",
  repository: "github.com/o/r",
  number: 1,
  title: "t",
  type: "Feature",
  state: "closed",
  stateReason: "completed",
  closedAt: new Date("2026-12-20T10:00:00Z"),
  chargeCodeId: null,
  projectId: null,
  clientId: null,
  costEur: eur("10"),
  apiCostEur: eur("12"),
  calls: 10,
  firstUseAt: new Date("2026-12-16T10:00:00Z"),
  lastUseAt: new Date("2026-12-19T10:00:00Z"),
  sessions: 2,
  persons: 1,
  compactions: 0,
  userTurns: 4,
  hasInitiator: true,
  cacheRate: 0.8,
  subagentCostEur: eur("1"),
  peakContextPct: 50,
  highContextSessions: 0,
  effortDominant: "medium",
  changeRequests: 1,
  mergedChangeRequests: 1,
  closedUnmerged: 0,
  branchCreatedAt: new Date("2026-12-16T10:00:00Z"),
  readyAt: new Date("2026-12-18T10:00:00Z"),
  firstReviewAt: new Date("2026-12-18T12:00:00Z"),
  mergedAt: new Date("2026-12-19T10:00:00Z"),
  additions: 10,
  deletions: 2,
  changedFiles: 1,
  commits: 2,
  reviewRounds: 1,
  ciRed: false,
  reopenings: 0,
  forgeMinutes: 120,
  redmineHours: null,
  estimatedHours: null,
  ...over,
});

describe("unidad de trabajo frente a lo normal (11 § 3, D99)", () => {
  const now = new Date("2026-12-31T12:00:00Z");
  const deps = { launch: new Date("2026-12-15T00:00:00Z"), now, thresholds: T };

  it("una entregada sin PR mergeada cuenta en el coste pero no en el ciclo ni en las rondas", () => {
    const m = measuresOf(unit({ mergedChangeRequests: 0, mergedAt: null }), now);
    expect(m.cost).toBe(10);
    expect(m.durationDays).toBeNull();
    expect(m.reviewRounds).toBeNull();
    expect(m.readyToMergeHours).toBeNull();
    expect(measuresOf(unit(), now)).toMatchObject({ durationDays: 3, reviewRounds: 1 });
  });

  it("10 Feature entregadas forman lo normal; una not_planned y una anterior al lanzamiento no", () => {
    const delivered = Array.from({ length: 10 }, (_, i) =>
      unit({ workItemId: `f${i}`, costEur: eur(String(i + 1)) }),
    );
    const noise = [
      unit({ workItemId: "np", stateReason: "not_planned", costEur: eur("100") }),
      unit({ workItemId: "old", closedAt: new Date("2026-12-01T00:00:00Z"), costEur: eur("100") }),
    ];
    const normals = typeNormals([...delivered, ...noise], deps);
    expect(normals.get("Feature")?.cost).toEqual({ median: 5.5, sample: 10 });
    const nine = typeNormals(delivered.slice(1), deps);
    expect(nine.get("Feature")?.cost.median).toBeNull();
    const expensive = compareUnit(unit({ costEur: eur("11.01"), state: "open" }), normals, now, T);
    expect(expensive.cost.red).toBe(true);
    expect(expensive.cost.times).toBeCloseTo(2.0018, 3);
  });
});
