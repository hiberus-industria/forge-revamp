// Aceptación de P2.3b (dominio): `resolve` según 05 § algoritmo, en dos partes (D98), y la regla del
// número de issue en el nombre de la rama.
import { describe, expect, it } from "vitest";
import {
  type ActiveContext,
  activeContextAt,
  assignTo,
  type CatalogView,
  type ChargeCodeId,
  type ManualAssignment,
  resolve,
  type Target,
  type WorkItemId,
} from "../../src/modules/attribution/domain/attribution.ts";
import { issueNumberFromBranch } from "../../src/modules/attribution/domain/branch.ts";

const cc = (s: string) => s as ChargeCodeId;
const wi = (s: string) => s as WorkItemId;

/** Issues con su tarea; `closed` son tareas que no admiten imputación (D119). */
const view = (
  tasks: Record<string, string | null>,
  closed: readonly string[] = [],
): CatalogView => ({
  chargeCodeOf: (id) => {
    const t = tasks[id];
    return t ? cc(t) : null;
  },
  usable: (id) => !closed.includes(id),
});

const catalog = view({ "#56": "T56", "#60": null, "#70": "T70" });
const input = (over: {
  manual?: ManualAssignment | null;
  context?: Target | null;
  branchWorkItem?: string | null;
  catalog?: CatalogView;
}) => ({
  manual: over.manual ?? null,
  context: over.context ?? null,
  branchWorkItem: over.branchWorkItem ? wi(over.branchWorkItem) : null,
  catalog: over.catalog ?? catalog,
});

describe("issueNumberFromBranch", () => {
  it.each([
    ["56-login", 56],
    ["56_login", 56],
    ["feat/152-exportar-csv", 152],
    ["fix.v2/7-x", 7],
  ])("%s → #%i", (branch, n) => expect(issueNumberFromBranch(branch)).toBe(n));

  it.each([
    "release/2026-12",
    "main",
    "develop",
    "spike/mqtt-pruebas",
    "56",
    "feat/sub/152-x",
    "login-56",
  ])("%s → sin issue", (branch) => expect(issueNumberFromBranch(branch)).toBeNull());
});

describe("resolve", () => {
  it("rama vinculada a una issue con tarea → esa tarea y su issue", () => {
    expect(resolve(input({ branchWorkItem: "#56" }))).toEqual({
      status: "resolved",
      source: "work_item",
      chargeCodeId: "T56",
      workItemId: "#56",
      workItemSource: "branch",
    });
  });

  it("issue sin tarea → sin resolver, pero con la issue", () => {
    expect(resolve(input({ branchWorkItem: "#60" }))).toEqual({
      status: "unresolved",
      source: null,
      chargeCodeId: null,
      workItemId: "#60",
      workItemSource: "branch",
    });
  });

  it("sin rama ni asignación → sin resolver y sin issue", () => {
    expect(resolve(input({}))).toMatchObject({ status: "unresolved", workItemId: null });
  });

  it("la asignación manual gana al contexto activo y a la rama", () => {
    const r = resolve(
      input({
        manual: { chargeCodeId: cc("TM"), workItemId: null },
        context: { kind: "charge_code", id: cc("TC") },
        branchWorkItem: "#56",
      }),
    );
    expect(r).toMatchObject({ status: "resolved", source: "manual", chargeCodeId: "TM" });
  });

  it("asignar a una issue sin tarea no resuelve; la issue elegida gana a la de la rama", () => {
    const r = resolve(
      input({ manual: { chargeCodeId: null, workItemId: wi("#60") }, branchWorkItem: "#56" }),
    );
    // Ni siquiera vale la tarea de la issue de la rama: la decisión de la persona es la #60.
    expect(r).toEqual({
      status: "unresolved",
      source: null,
      chargeCodeId: null,
      workItemId: "#60",
      workItemSource: "manual",
    });
  });

  it("asignar a una issue con tarea → su tarea, por la asignación manual", () => {
    expect(resolve(input({ manual: { chargeCodeId: null, workItemId: wi("#70") } }))).toMatchObject(
      { status: "resolved", source: "manual", chargeCodeId: "T70", workItemSource: "manual" },
    );
  });

  it("una tarea asignada a mano en la rama 56-x conserva la issue #56 (D98)", () => {
    expect(
      resolve(
        input({ manual: { chargeCodeId: cc("T9"), workItemId: null }, branchWorkItem: "#56" }),
      ),
    ).toEqual({
      status: "resolved",
      source: "manual",
      chargeCodeId: "T9",
      workItemId: "#56",
      workItemSource: "branch",
    });
  });

  it("forge use en una tarea → esa tarea, y el uso sigue contando en la issue de la rama", () => {
    expect(
      resolve(input({ context: { kind: "charge_code", id: cc("T9") }, branchWorkItem: "#56" })),
    ).toEqual({
      status: "resolved",
      source: "active_context",
      chargeCodeId: "T9",
      workItemId: "#56",
      workItemSource: "branch",
    });
  });

  it("forge use en una issue → esa issue y su tarea, aunque la rama diga otra", () => {
    expect(
      resolve(input({ context: { kind: "work_item", id: wi("#70") }, branchWorkItem: "#56" })),
    ).toEqual({
      status: "resolved",
      source: "active_context",
      chargeCodeId: "T70",
      workItemId: "#70",
      workItemSource: "active_context",
    });
  });

  it("una tarea cerrada no cuenta: se prueba el paso siguiente (D119)", () => {
    const closed = view({ "#56": "T56" }, ["TM"]);
    expect(
      resolve(
        input({
          manual: { chargeCodeId: cc("TM"), workItemId: null },
          branchWorkItem: "#56",
          catalog: closed,
        }),
      ),
    ).toMatchObject({ status: "resolved", source: "work_item", chargeCodeId: "T56" });
    expect(
      resolve(input({ branchWorkItem: "#56", catalog: view({ "#56": "T56" }, ["T56"]) })),
    ).toMatchObject({ status: "unresolved", workItemId: "#56" });
  });
});

describe("assignTo", () => {
  it("asignar una tarea conserva la issue elegida a mano", () => {
    const issue = assignTo(null, { kind: "work_item", id: wi("#60") });
    expect(issue).toEqual({ chargeCodeId: null, workItemId: "#60" });
    expect(assignTo(issue, { kind: "charge_code", id: cc("T9") })).toEqual({
      chargeCodeId: "T9",
      workItemId: "#60",
    });
  });

  it("asignar una issue quita la tarea elegida a mano (manda la de la issue)", () => {
    expect(
      assignTo({ chargeCodeId: cc("T9"), workItemId: null }, { kind: "work_item", id: wi("#70") }),
    ).toEqual({ chargeCodeId: null, workItemId: "#70" });
  });
});

describe("activeContextAt", () => {
  const at = (s: string) => new Date(`2026-12-14T${s}:00Z`);
  const ctx = (from: string, to: string | null, deviceId: string | null = null): ActiveContext => ({
    deviceId,
    target: { kind: "charge_code", id: cc(`T${from}`) },
    startsAt: at(from),
    endsAt: to ? at(to) : null,
  });

  it("cubre `[inicio, fin)` y, si se solapan, gana el más reciente", () => {
    const list = [ctx("09:00", "11:00"), ctx("10:00", null)];
    expect(activeContextAt(list, at("08:59"), "d1")).toBeNull();
    expect(activeContextAt(list, at("09:30"), "d1")?.target.id).toBe("T09:00");
    expect(activeContextAt(list, at("10:30"), "d1")?.target.id).toBe("T10:00");
  });

  it("uno de un dispositivo no vale en otro", () => {
    const list = [ctx("09:00", "11:00", "d1")];
    expect(activeContextAt(list, at("10:00"), "d1")).not.toBeNull();
    expect(activeContextAt(list, at("10:00"), "d2")).toBeNull();
  });

  it("deja de valer en su fin", () => {
    expect(activeContextAt([ctx("09:00", "11:00")], at("11:00"), "d1")).toBeNull();
  });
});
