import { describe, expect, it } from "vitest";
import { ApiError, type ProblemType } from "../api/client.ts";
import { retryKey, saveError } from "./redmine-key.tsx";

const failed = (status: number, type: ProblemType, detail?: string) =>
  new ApiError(status, { type, title: "Título", status, ...(detail ? { detail } : {}) });

const NO_REDMINE = failed(503, "urn:forge:tracker-not-configured");
const NO_IDENTITY = failed(503, "urn:forge:identity-unavailable");

describe("clave de Redmine: qué falla lo dice el type, no el 503 (D216)", () => {
  it("al guardar, solo nombra a Redmine cuando es Redmine", () => {
    expect(saveError(NO_REDMINE)).toBe("Este servidor de Forge no está conectado a Redmine.");
    expect(saveError(failed(502, "about:blank"))).toContain("Redmine no responde ahora.");
    for (const error of [NO_IDENTITY, new ApiError(503, null)]) {
      expect(saveError(error)).toBe(
        "Forge no responde ahora. Tu clave no se ha guardado: prueba en un momento.",
      );
    }
    expect(saveError(failed(422, "about:blank", "Redmine no acepta esta clave de acceso."))).toBe(
      "Redmine no acepta esta clave de acceso.",
    );
    expect(saveError(new Error("red"))).toBe("No se ha podido guardar la clave.");
  });

  it("reintenta lo pasajero, no un servidor sin Redmine ni un 4xx", () => {
    expect(retryKey(0, NO_REDMINE)).toBe(false);
    expect(retryKey(0, failed(403, "urn:forge:no-access"))).toBe(false);
    expect(retryKey(0, NO_IDENTITY)).toBe(true);
    expect(retryKey(1, new Error("red"))).toBe(true);
    expect(retryKey(2, NO_IDENTITY)).toBe(false);
  });
});
