import { describe, expect, it } from "vitest";
import { CALLBACK_PATH, safeReturnTo } from "./session.ts";

describe("vuelta tras el login", () => {
  it("vuelve a la ruta de la SPA en la que estaba", () => {
    expect(safeReturnTo("/timesheet?day=2026-12-10")).toBe("/timesheet?day=2026-12-10");
  });

  it.each([
    ["otro origen", "https://evil.example/"],
    ["protocolo relativo", "//evil.example/"],
    ["la propia vuelta del login", `${CALLBACK_PATH}?code=x`],
    ["sin estado", undefined],
  ])("con %s, a Tu trabajo", (_, value) => {
    expect(safeReturnTo(value)).toBe("/");
  });
});
