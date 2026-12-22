import { describe, expect, it } from "vitest";
import { matches } from "./command.tsx";

describe("buscar en una lista", () => {
  it("por un trozo del nombre, sin tildes ni mayúsculas; nunca por el id", () => {
    expect(matches("c-1", "ceramicas", ["Cerámicas Valdejalón"])).toBe(1);
    expect(matches("c-1", "  VALDE ", ["Cerámicas Valdejalón"])).toBe(1);
    expect(matches("c-1", "c-1", ["Cerámicas Valdejalón"])).toBe(0);
    expect(matches("Ferroluz", "ferro")).toBe(1);
  });
});
