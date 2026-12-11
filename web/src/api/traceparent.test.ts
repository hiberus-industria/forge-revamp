import { describe, expect, it } from "vitest";
import { newTraceparent } from "./traceparent.ts";

describe("traceparent", () => {
  it("sigue el formato W3C, versión 00 y muestreado", () => {
    expect(newTraceparent()).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  });

  it("cada petición lleva una traza nueva", () => {
    expect(newTraceparent()).not.toBe(newTraceparent());
  });

  it("nunca usa un id todo a ceros", () => {
    const values = ["0".repeat(32), "ab".repeat(16), "0".repeat(16), "cd".repeat(8)];
    const random = () => values.shift() ?? "";
    expect(newTraceparent(random)).toBe(`00-${"ab".repeat(16)}-${"cd".repeat(8)}-01`);
  });
});
