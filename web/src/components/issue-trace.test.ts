// El trazo con eje relativo de Equipo (11 § 5.3): cada issue empieza el día 1, con una escala común.
import { describe, expect, it } from "vitest";
import { type RelativeItem, relativeTraces } from "./issue-trace.ts";

const item = (o: Partial<RelativeItem> & { id: string }): RelativeItem => ({
  sessions: [],
  milestones: { branchCreatedAt: null, readyAt: null, firstReviewAt: null, mergedAt: null },
  ciRedAt: null,
  ...o,
});
const session = (day: string, costEur: string, highContext = false) => ({
  day,
  costEur,
  highContext,
});

describe("relativeTraces", () => {
  it("pone el día 1 en la primera sesión de cada issue y sus hitos en su día", () => {
    const { axis, rows } = relativeTraces([
      item({
        id: "a",
        // Cruza el cambio de hora de marzo: los días siguen siendo días.
        sessions: [session("2027-03-29", "4"), session("2027-03-27", "1")],
        milestones: {
          branchCreatedAt: "2027-03-20T10:00:00Z",
          readyAt: "2027-03-28T10:00:00Z",
          firstReviewAt: null,
          // Las 22:30 UTC del 30 son ya el 31 en Madrid.
          mergedAt: "2027-03-30T22:30:00Z",
        },
        ciRedAt: "2027-03-29T10:00:00Z",
      }),
      item({ id: "b", sessions: [session("2026-12-09", "1", true)] }),
    ]);
    expect(axis.days).toHaveLength(8);
    expect(axis.labels.map((l) => l.text)).toEqual(
      Array.from({ length: 8 }, (_, i) => `día ${i + 1}`),
    );
    expect(rows.get("a")?.bars.map((b) => [b.index, b.height])).toEqual([
      [2, 1],
      [0, 0.5],
    ]);
    expect(rows.get("a")?.marks.map((m) => [m.kind, m.index])).toEqual([
      ["ready", 1],
      ["ci", 2],
      ["merge", 4],
    ]);
    // La misma escala de coste en las dos filas.
    expect(rows.get("b")?.bars[0]).toMatchObject({ index: 0, height: 0.5, highContext: true });
    expect(rows.get("b")?.bars[0]?.label).toContain("Sesión del día 1");
  });

  it("crece con la issue más larga y no amontona las etiquetas", () => {
    const { axis } = relativeTraces([
      item({ id: "a", sessions: [session("2027-01-01", "1"), session("2027-01-20", "1")] }),
    ]);
    expect(axis.days).toHaveLength(20);
    expect(axis.labels.map((l) => l.text)).toEqual([
      "día 1",
      "día 4",
      "día 7",
      "día 10",
      "día 13",
      "día 16",
      "día 19",
    ]);
  });
});
