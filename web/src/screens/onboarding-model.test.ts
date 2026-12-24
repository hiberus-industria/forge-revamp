import { describe, expect, it } from "vitest";
import {
  connectedText,
  firstPending,
  type OnboardingSteps,
  reachable,
  reminder,
} from "./onboarding-model.ts";
import type { Device } from "./settings-model.ts";

const steps = (done: Partial<OnboardingSteps>): OnboardingSteps => ({
  intro: false,
  install: false,
  redmine: false,
  ...done,
});

const device = (label: string): Device => ({
  id: label,
  label,
  os: "linux",
  arch: "amd64",
  createdAt: "2026-12-15T08:00:00Z",
  connection: "online",
  status: { at: "2026-12-15T09:00:00Z", cliVersion: "0.9.0", tools: [], discardedChannels: [] },
});

describe("Primeros pasos", () => {
  it("se abre en el primer paso sin hacer; con todo hecho, en el último", () => {
    expect(firstPending(steps({}))).toBe(1);
    expect(firstPending(steps({ intro: true }))).toBe(2);
    expect(firstPending(steps({ intro: true, install: true }))).toBe(3);
    expect(firstPending(steps({ intro: true, install: true, redmine: true }))).toBe(3);
  });

  it("sin instalar no se pasa de «Instala Forge»", () => {
    expect(reachable(steps({}), 1)).toBe(1);
    expect(reachable(steps({ intro: true }), 1)).toBe(2);
    expect(reachable(steps({ intro: true, install: true }), 2)).toBe(3);
    expect(reachable(steps({}), 3)).toBe(3);
  });

  it("nombra los dispositivos conectados", () => {
    expect(connectedText([])).toBe("Ningún dispositivo conectado todavía.");
    expect(connectedText([device("portátil")])).toBe("portátil conectado.");
    expect(connectedText([device("a"), device("b"), device("c")])).toBe("a, b y c conectados.");
  });

  it("Tu trabajo recuerda cuántos pasos faltan y por qué importa el primero", () => {
    expect(reminder({ steps: steps({ redmine: true }), pending: 2, dismissed: true })).toEqual({
      message: "Te faltan 2 de los 3 primeros pasos.",
      why: "Sin Forge en ningún dispositivo, tu mes seguirá en blanco.",
    });
    expect(
      reminder({
        steps: steps({ intro: true, install: true }),
        pending: 1,
        dismissed: false,
      }),
    ).toEqual({
      message: "Te falta 1 de los 3 primeros pasos.",
      why: "Sin tu clave de Redmine, las horas que confirmes quedan pendientes de envío.",
    });
    expect(
      reminder({
        steps: steps({ intro: true, install: true, redmine: true }),
        pending: 0,
        dismissed: false,
      }),
    ).toBeNull();
  });
});
