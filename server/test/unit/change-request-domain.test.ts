// Dominio de P3.1: ramas de integración (05, D75), rondas de revisión y CI en rojo (D90), y el
// cuerpo del comentario de coste de la PR (D37, D59).
import { describe, expect, it } from "vitest";
import { ciSignals, isIntegrationBranch, reviewRounds } from "../../src/modules/catalog/index.ts";
import { prReference, renderPrComment } from "../../src/modules/reporting/domain/pr-comment.ts";
import { formatEur, PR_COST_MARKER } from "../../src/modules/reporting/index.ts";
import { type Decimal, parseDecimal } from "../../src/shared/kernel/index.ts";

const d = (s: string): Decimal => {
  const v = parseDecimal(s);
  if (!v) throw new Error(s);
  return v;
};

describe("ramas de integración (D75)", () => {
  const facts = { defaultBranch: "main", isBase: false, belongsToIssue: false };

  it.each([
    ["main", facts],
    ["trunk", { ...facts, defaultBranch: "trunk" }],
    ["master", facts],
    ["develop", facts],
    ["release/2026-12", facts],
    // Destino de una PR y sin issue: `pre`, `staging`…
    ["pre", { ...facts, isBase: true }],
  ])("%s es de integración", (branch, f) => expect(isIntegrationBranch(branch, f)).toBe(true));

  it.each([
    ["56-login", facts],
    // Destino de una PR encadenada, pero de una issue: sigue siendo de feature.
    ["56-login", { ...facts, isBase: true, belongsToIssue: true }],
    ["spike-cache", facts],
  ])("%s no lo es", (branch, f) => expect(isIntegrationBranch(branch, f)).toBe(false));
});

describe("señales de la PR (D90)", () => {
  const at = new Date("2026-12-11T10:00:00Z");

  it("rondas: commits distintos con revisión humana; los bots no cuentan", () => {
    expect(
      reviewRounds([
        { externalId: "1", byBot: false, commitSha: "a" },
        { externalId: "2", byBot: false, commitSha: "a" },
        { externalId: "3", byBot: true, commitSha: "b" },
      ]),
    ).toBe(1);
    expect(
      reviewRounds([
        { externalId: "1", byBot: false, commitSha: "a" },
        { externalId: "2", byBot: false, commitSha: "b" },
        // Commit que ya no existe: cuenta como la suya propia.
        { externalId: "3", byBot: false, commitSha: null },
      ]),
    ).toBe(3);
  });

  it("CI en rojo: failure o timed_out antes del merge; action_required, neutral o skipped no", () => {
    const merge = new Date("2026-12-12T00:00:00Z");
    const check = (conclusion: string, completedAt = at, attempt = 1) => ({
      conclusion,
      completedAt,
      attempt,
    });
    expect(
      ciSignals([check("action_required"), check("neutral"), check("skipped")], merge),
    ).toEqual({ redBeforeMerge: false, reruns: false });
    expect(ciSignals([check("timed_out")], merge).redBeforeMerge).toBe(true);
    // En rojo después del merge (p. ej. en la rama ya cerrada): no cuenta.
    expect(
      ciSignals([check("failure", new Date("2026-12-13T00:00:00Z"))], merge).redBeforeMerge,
    ).toBe(false);
    // Sin merge: cualquier rojo hasta ahora.
    expect(ciSignals([check("failure")], null).redBeforeMerge).toBe(true);
    expect(ciSignals([check("success", at, 2)], merge).reruns).toBe(true);
  });
});

describe("comentario de coste", () => {
  const labels = {
    tool: (k: string) => ({ claude_code: "Claude Code", opencode: "opencode" })[k] ?? k,
    chargeCode: (id: string) => (id === "cc1" ? "Redmine #4821 Migrar a OIDC" : null),
  };

  it("euros en es-ES con miles", () => {
    expect(formatEur(d("31.4"))).toBe("31,40 €");
    expect(formatEur(d("1234.567"))).toBe("1.234,57 €");
    expect(formatEur(d("1234567"))).toBe("1.234.567,00 €");
    expect(formatEur(d("0.004"))).toBe("0,00 €");
  });

  it("total, herramientas de más a menos y una línea por tarea conocida", () => {
    const body = renderPrComment(
      [
        { toolKind: "opencode", chargeCodeId: "cc1", costEur: d("6.9") },
        { toolKind: "claude_code", chargeCodeId: "cc1", costEur: d("20") },
        { toolKind: "claude_code", chargeCodeId: null, costEur: d("4.5") },
        { toolKind: "claude_code", chargeCodeId: "otra", costEur: d("0.001") },
      ],
      labels,
      false,
    );
    expect(body).toBe(
      [
        PR_COST_MARKER,
        "**Coste de IA de esta PR: 31,40 €**",
        "Claude Code 24,50 €, opencode 6,90 €",
        "Redmine #4821 Migrar a OIDC",
      ].join("\n"),
    );
  });

  it("sin coste no se comenta, salvo para dejar a cero uno que ya existe", () => {
    expect(renderPrComment([], labels, false)).toBeNull();
    expect(renderPrComment([], labels, true)).toBe(
      `${PR_COST_MARKER}\n**Coste de IA de esta PR: 0,00 €**`,
    );
  });
});

describe("línea de referencia del comentario (D37, D91, D189)", () => {
  const issue = (number: number, type: string | null) => ({
    workItemId: `w${number}`,
    repository: "github.com/hiberus/picking",
    number,
    type,
  });
  const medians = (type: string) => (type === "Feature" ? 9.8 : null);
  const fichaUrl = (id: string) => `https://forge.test/work-items/${id}`;
  const labels = { tool: (k: string) => k, chargeCode: () => null };

  it("veces lo normal del coste de la PR frente a la mediana de su tipo, con la ficha de la primera issue", () => {
    const reference = prReference({
      total: d("17.64"),
      issues: [issue(9, "Feature"), issue(4, "Feature")],
      costMedian: medians,
      fichaUrl,
    });
    expect(reference).toEqual({
      times: expect.closeTo(1.8, 9),
      type: "Feature",
      url: fichaUrl("w4"),
    });
    const body = renderPrComment(
      [{ toolKind: "claude_code", chargeCodeId: null, costEur: d("17.64") }],
      labels,
      false,
      reference,
    );
    expect(body?.split("\n").at(-1)).toBe(
      "1,8 veces lo normal de una Feature. [Ver en Forge](https://forge.test/work-items/w4)",
    );
  });

  it.each([
    ["sin issues de cierre", []],
    ["con tipos distintos", [issue(1, "Feature"), issue(2, "Bug")]],
    ["sin tipo", [issue(1, null)]],
    ["sin 10 entregadas del tipo (sin mediana)", [issue(1, "Bug")]],
  ])("no hay referencia %s", (_case, issues) => {
    expect(prReference({ total: d("5"), issues, costMedian: medians, fichaUrl })).toBeNull();
  });

  it("sin la URL pública de Forge, la línea va sin enlace", () => {
    const body = renderPrComment(
      [{ toolKind: "claude_code", chargeCodeId: null, costEur: d("19.6") }],
      labels,
      false,
      { times: 2, type: "Feature", url: null },
    );
    expect(body?.split("\n").at(-1)).toBe("2,0 veces lo normal de una Feature.");
  });
});
