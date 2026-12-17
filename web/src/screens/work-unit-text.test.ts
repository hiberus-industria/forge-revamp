import { describe, expect, it } from "vitest";
import { marks, normalBand } from "../components/issue-trace.ts";
import { homeHeadline, type WeekIssue } from "./home-issues.ts";
import {
  type Note,
  noteFact,
  noteText,
  personLabel,
  timesNormal,
  weekLead,
} from "./work-unit-text.ts";

const highContext = (
  over: Partial<Extract<Note, { rule: "high_context" }>["facts"]> = {},
): Note => ({
  rule: "high_context",
  facts: { sessions: 2, durationMs: 3_600_000, peakPct: 88, weightPct: 44, ...over },
});

describe("notas de la semana (11 § 4)", () => {
  it("contexto alto: varias sesiones, una de días o de horas, y el peso solo desde el 30 %", () => {
    expect(noteText(highContext())).toBe(
      "2 sesiones por encima del 70 % de contexto, hasta el 88 %. Ahí se fue el 44 % del coste. Una sesión nueva con un resumen sale más barata.",
    );
    expect(
      noteFact(
        highContext({ sessions: 1, durationMs: 2 * 86_400_000, peakPct: 76, weightPct: 80 }),
      ),
    ).toBe(
      "Una sesión de 2 días por encima del 70 % de contexto, hasta el 76 %. Ahí se fue el 80 % del coste.",
    );
    expect(
      noteFact(highContext({ sessions: 1, durationMs: 3_600_000, peakPct: 84, weightPct: null })),
    ).toBe("Una sesión de 1 h por encima del 70 % de contexto, hasta el 84 %.");
  });

  it("compactaciones, esfuerzo alto en turnos cortos y caché baja", () => {
    expect(noteFact({ rule: "many_compactions", facts: { compactions: 3, sessions: 1 } })).toBe(
      "3 compactaciones en una sesión.",
    );
    expect(
      noteText({
        rule: "short_high_effort",
        facts: { effort: "max", turns: 6, costEur: "1.104000", weightPct: 46 },
      }),
    ).toBe(
      "Esfuerzo máximo en 6 turnos de una a tres llamadas: 1,10 €, el 46 % de su coste esta semana. Para preguntas cortas, con el esfuerzo medio basta.",
    );
    expect(noteFact({ rule: "low_cache", facts: { sessions: 2, cacheRatePct: 31 } })).toBe(
      "2 sesiones con el 31 % de caché.",
    );
  });

  it("veces lo normal con un decimal", () => {
    expect(timesNormal(3.84)).toBe("3,8 veces lo normal");
    expect(timesNormal(2.04)).toBe("2,0 veces lo normal");
  });
});

describe("entradilla de Tu trabajo (11 § 5)", () => {
  const item = (type: string | null, note: Note | null, expensive: boolean) => ({
    type,
    note,
    expensive,
  });

  it("las issues caras y lo que comparten", () => {
    expect(
      weekLead([item("Feature", highContext(), true), item("Feature", highContext(), true)]),
    ).toBe(
      "2 costaron más del doble de lo normal para una Feature, y en las dos el contexto se llenó.",
    );
    expect(weekLead([item("Bug", null, true), item("Feature", null, false)])).toBe(
      "Una costó más del doble de lo normal para una Bug.",
    );
  });

  it("sin issues caras, el hecho de la nota de más peso; sin notas, nada", () => {
    const light = highContext({ weightPct: 20 });
    const heavy = highContext({ weightPct: 60, peakPct: 90 });
    expect(weekLead([item("Feature", light, false), item("Bug", heavy, false)])).toBe(
      noteFact(heavy),
    );
    expect(weekLead([item("Feature", null, false)])).toBeNull();
  });

  it("el titular de la semana de otra persona habla de ella", () => {
    const issue: WeekIssue = {
      id: "i1",
      repository: "github.com/hiberus/picking",
      number: 142,
      title: "Migrar a OIDC",
      type: "Feature",
      delivered: true,
      closedAt: null,
      costEur: "31.400000",
      sessions: [],
      unit: null,
    };
    expect(homeHeadline([issue], "Ana").title).toBe("Ana entregó una issue por 31,40 €.");
  });
});

describe("persona de la fila en «Todo el equipo» (D92)", () => {
  it("nombres para managers; para el resto, «Tú» u «Otra persona»", () => {
    expect(
      personLabel([
        { id: "a", name: "Ana", me: false },
        { id: "b", name: "Bea", me: true },
      ]),
    ).toBe("Ana y Tú");
    expect(personLabel([{ id: null, name: null, me: false }])).toBe("Otra persona");
    expect(
      personLabel([
        { id: "b", name: "Bea", me: true },
        { id: null, name: null, me: false },
      ]),
    ).toBe("Tú y otra persona");
    expect(
      personLabel([
        { id: null, name: null, me: false },
        { id: null, name: null, me: false },
      ]),
    ).toBe("otras 2 personas");
  });
});

describe("trazo: hitos y banda de lo normal", () => {
  const days = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"];
  it("los hitos caen en su día de Madrid; fuera del calendario, no se dibujan", () => {
    expect(
      marks(
        {
          branchCreatedAt: null,
          readyAt: "2026-12-14T23:30:00Z", // ya es día 15 en Madrid
          firstReviewAt: "2026-12-01T10:00:00Z",
          mergedAt: "2026-12-17T10:00:00Z",
        },
        days,
      ),
    ).toEqual([
      { index: 1, kind: "ready", label: "PR lista" },
      { index: 3, kind: "merge", label: "merge" },
    ]);
  });

  it("la banda empieza en la primera sesión y dura la mediana; sin referencia, no hay banda", () => {
    const bar = { index: 1, stack: 0, height: 1, highContext: false, label: "" };
    const unit = (median: number | null) => ({
      totalCostEur: "1.000000",
      milestones: { branchCreatedAt: null, readyAt: null, firstReviewAt: null, mergedAt: null },
      normal: {
        costEur: { median: 9.8, sample: 12 },
        durationDays: { median, sample: median === null ? 4 : 12 },
      },
      timesNormal: null,
      expensive: false,
      note: null,
    });
    expect(normalBand([bar], unit(2), 4)).toEqual({ from: 1, to: 2 });
    expect(normalBand([bar], unit(9), 4)).toEqual({ from: 1, to: 3 });
    expect(normalBand([bar], unit(null), 4)).toBeNull();
  });
});
