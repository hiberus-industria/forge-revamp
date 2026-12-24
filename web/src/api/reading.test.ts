import { describe, expect, it } from "vitest";
import { ApiError, type ProblemType } from "./client.ts";
import { denied, frameState, reading } from "./reading.ts";

const answered = (status: number, type: ProblemType = "about:blank") =>
  new ApiError(status, { type, title: "Título", status });
/** De un proxy delante de Forge: sin el problema de la API. */
const fromProxy = (status: number) => new ApiError(status, null);

const TRANSIENT = [
  new TypeError("Failed to fetch"),
  answered(500),
  answered(503, "urn:forge:identity-unavailable"),
  fromProxy(502),
  fromProxy(404),
  fromProxy(403),
];

describe("lo que se enseña de una lectura (D220)", () => {
  it("conserva lo que ya se ve si falla la siguiente", () => {
    for (const error of TRANSIENT) {
      expect(reading({ data: "día", error })).toEqual({ data: "día", failed: false });
    }
  });

  it("sin nada que enseñar, distingue el fallo de la espera", () => {
    for (const error of TRANSIENT) {
      expect(reading({ data: undefined, error })).toEqual({ data: undefined, failed: true });
    }
    expect(reading({ data: undefined, error: null })).toEqual({ data: undefined, failed: false });
  });

  it("un 403 o un 404 de Forge sustituyen lo que hubiera", () => {
    for (const status of [403, 404] as const) {
      expect(reading({ data: "día", error: answered(status) })).toEqual({
        data: undefined,
        failed: true,
      });
      expect(denied(answered(status))).toBe(status);
    }
    for (const error of [...TRANSIENT, answered(409), null]) expect(denied(error)).toBeNull();
  });

  it("un dato nulo es un dato: la clave de Redmine que no hay", () => {
    expect(reading({ data: null, error: answered(500) })).toEqual({ data: null, failed: false });
  });
});

describe("el marco según /v1/me", () => {
  const NO_ACCESS = answered(403, "urn:forge:no-access");

  it("cargando, fallo y listo", () => {
    expect(frameState({ data: undefined, error: null })).toBe("loading");
    expect(frameState({ data: {}, error: null })).toBe("ready");
    for (const error of TRANSIENT) {
      expect(frameState({ data: undefined, error })).toBe("failed");
      expect(frameState({ data: {}, error })).toBe("ready");
    }
  });

  it("sin acceso, haya o no datos", () => {
    expect(frameState({ data: undefined, error: NO_ACCESS })).toBe("no_access");
    expect(frameState({ data: {}, error: NO_ACCESS })).toBe("no_access");
  });
});
