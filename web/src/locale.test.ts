import { describe, expect, it } from "vitest";
import { formatEuro } from "./locale.js";

describe("formatEuro", () => {
  it("usa el formato es-ES con separador de miles", () => {
    expect(formatEuro(1234.56)).toBe("1.234,56 €");
  });
});
