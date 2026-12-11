import { describe, expect, it } from "vitest";
import { isActive, navigation } from "./navigation.ts";

const user = { roles: ["forge-user" as const], counters: { timesheet: 0, settings: 0 } };
const manager = {
  roles: ["forge-user" as const, "forge-manager" as const],
  counters: { timesheet: 1, settings: 2, catalog: 4, health: 5 },
};

const labels = (groups: ReturnType<typeof navigation>) =>
  groups.map((g) => [g.label, g.items.map((i) => i.label)]);

describe("navegación (D95)", () => {
  it("sin rol de manager, Gestión solo muestra Proyectos: ni Catálogo ni Salud", () => {
    expect(labels(navigation(user))).toEqual([
      [null, ["Tu trabajo", "Issues", "Equipo"]],
      [null, ["Horas"]],
      ["Gestión", ["Proyectos"]],
      [null, ["Ajustes"]],
    ]);
  });

  it("un manager ve Gestión completa", () => {
    expect(labels(navigation(manager))[2]).toEqual([
      "Gestión",
      ["Proyectos", "Cierre de mes", "Catálogo", "Salud"],
    ]);
  });

  it("los contadores dicen lo pendiente; a 0 no se pintan", () => {
    const counts = navigation(manager)
      .flatMap((g) => g.items)
      .map((i) => [i.label, i.count]);
    expect(counts).toContainEqual(["Horas", "1 día"]);
    expect(counts).toContainEqual(["Catálogo", "4"]);
    expect(counts).toContainEqual(["Salud", "5"]);
    expect(counts).toContainEqual(["Ajustes", "2"]);
    expect(counts).toContainEqual(["Proyectos", null]);
    const none = navigation(user).flatMap((g) => g.items.map((i) => i.count));
    expect(none.every((c) => c === null)).toBe(true);
  });

  it("Horas cuenta días en plural", () => {
    const horas = navigation({ ...user, counters: { timesheet: 3, settings: 0 } })[1]?.items[0];
    expect(horas?.count).toBe("3 días");
  });

  it("las pantallas de detalle marcan su sección", () => {
    const items = navigation(manager).flatMap((g) => g.items);
    const active = (path: string) => items.filter((i) => isActive(i, path)).map((i) => i.label);
    expect(active("/")).toEqual(["Tu trabajo"]);
    expect(active("/work-items/42")).toEqual(["Issues"]);
    expect(active("/reports")).toEqual(["Cierre de mes"]);
    expect(active("/timesheet")).toEqual(["Horas"]);
    expect(active("/no-existe")).toEqual([]);
  });
});
