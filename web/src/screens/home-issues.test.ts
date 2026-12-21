import { describe, expect, it } from "vitest";
import {
  axis,
  bars,
  baseline,
  closeNote,
  homeHeadline,
  issueMeta,
  issuesTitle,
  pendingAction,
  type WeekIssue,
} from "./home-issues.ts";

const issue = (over: Partial<WeekIssue> = {}): WeekIssue => ({
  id: "i1",
  repository: "github.com/hiberus/picking",
  number: 142,
  title: "Migrar a OIDC",
  type: "Feature",
  delivered: false,
  closedAt: null,
  costEur: "31.400000",
  sessions: [],
  unit: null,
  ...over,
});

describe("titular de Tu trabajo (11 § 5)", () => {
  it("entregas, en curso o nada", () => {
    expect(
      homeHeadline([issue({ delivered: true }), issue({ id: "i2", costEur: "2.004" })]),
    ).toEqual({
      title: "Entregaste una issue por 31,40 €.",
      lead: "Y llevas 2,00 € en una issue en curso.",
    });
    expect(homeHeadline([issue(), issue({ id: "i2" })]).title).toBe(
      "Llevas 62,80 € en 2 issues en curso.",
    );
    expect(homeHeadline([]).title).toBe("Nada esta semana.");
  });
});

describe("acción principal", () => {
  it("confirmar el día pendiente más antiguo, con lo que queda sin enviar", () => {
    expect(
      pendingAction({
        unconfirmed: ["2026-12-17"],
        minutes: 450,
        costEur: "12.700000",
        rejected: [],
      }),
    ).toEqual({
      day: "2026-12-17",
      label: "Confirmar el jueves 17",
      note: "7\u00a0h\u00a030 y 12,70 € sin enviar a Redmine.",
    });
    expect(
      pendingAction({
        unconfirmed: ["2026-12-15", "2026-12-17"],
        minutes: 60,
        costEur: "1",
        rejected: [],
      })?.note,
    ).toBe("2 días sin confirmar: 1\u00a0h\u00a000 y 1,00 € sin enviar a Redmine.");
  });

  it("sin días sin confirmar, revisar un envío rechazado; si no, nada", () => {
    expect(
      pendingAction({ unconfirmed: [], minutes: 0, costEur: "0", rejected: ["2026-12-15"] })?.label,
    ).toBe("Revisar el martes 15");
    expect(pendingAction({ unconfirmed: [], minutes: 0, costEur: "0", rejected: [] })).toBeNull();
  });

  it("cuenta atrás al cierre (D164)", () => {
    expect(closeNote({ period: "2026-11", target: "2026-12-02", daysLeft: 3 })).toBe(
      "Cierre de noviembre en 3 días.",
    );
    expect(closeNote({ period: "2026-11", target: "2026-12-02", daysLeft: 0 })).toBe(
      "Cierre de noviembre hoy.",
    );
    expect(closeNote({ period: "2026-11", target: "2026-12-02", daysLeft: null })).toBe(
      "Cierre de noviembre pendiente.",
    );
    expect(closeNote(null)).toBeNull();
  });
});

describe("el trazo", () => {
  const ax = axis("2026-11-30", "2026-12-18", "2026-12-18");

  it("calendario común con los lunes y hoy en el eje", () => {
    expect(ax.days).toHaveLength(19);
    expect(ax.labels.map((l) => l.text)).toEqual(["30 nov", "lun 7", "lun 14", "hoy"]);
    expect(ax.weekends).toEqual([5, 6, 12, 13]);
    expect(issuesTitle("2026-11-30", "2026-12-18", "2026-12-18")).toBe(
      "Tus issues, del 30 de noviembre a hoy",
    );
  });

  it("barras con escala común y apiladas en el mismo día", () => {
    const items = [
      issue({
        sessions: [
          { day: "2026-12-01", costEur: "4", highContext: false },
          { day: "2026-12-01", costEur: "1", highContext: false },
        ],
      }),
      issue({ id: "i2", sessions: [{ day: "2026-12-10", costEur: "16", highContext: false }] }),
    ];
    const b = bars(items, ax.days);
    expect(b.get("i1")?.map((x) => [x.index, x.stack, x.height])).toEqual([
      [1, 0, 0.5],
      [1, 1, 0.25],
    ]);
    expect(b.get("i2")?.[0]?.height).toBe(1);
    expect(baseline(b.get("i1") ?? [], ax.days.length, false)).toEqual({ from: 1, to: 18 });
    expect(baseline(b.get("i2") ?? [], ax.days.length, true)).toEqual({ from: 10, to: 10 });
    expect(issueMeta(issue({ type: null }))).toBe("picking #142, Sin tipo");
  });
});

describe("eje", () => {
  it("un lunes pegado a hoy no tapa su etiqueta", () => {
    expect(axis("2026-11-30", "2026-12-15", "2026-12-15").labels.map((l) => l.text)).toEqual([
      "30 nov",
      "lun 7",
      "hoy",
    ]);
  });
});
