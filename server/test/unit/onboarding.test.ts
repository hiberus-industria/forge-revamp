import { describe, expect, it } from "vitest";
import type { DeviceId, DeviceStatus } from "../../src/modules/identity/domain/device.ts";
import { onboarding } from "../../src/modules/identity/domain/onboarding.ts";

const status: DeviceStatus = {
  deviceId: "d1" as DeviceId,
  at: new Date("2026-12-15T09:00:00Z"),
  cliVersion: "0.9.0",
  tools: [],
  discardedChannels: [],
  rejected: null,
  doctor: null,
};

const base = { introAt: null, dismissedAt: null, statuses: [], trackerKeyValid: false };

describe("Primeros pasos (D169)", () => {
  it("sin nada hecho faltan los tres", () => {
    expect(onboarding(base)).toEqual({
      steps: { intro: false, install: false, redmine: false },
      pending: 3,
      dismissed: false,
    });
  });

  it("un dispositivo registrado sin heartbeat no cuenta como instalado", () => {
    expect(onboarding({ ...base, statuses: [null] }).steps.install).toBe(false);
  });

  it("con heartbeat, la instalación y «Antes de empezar» salen hechas; con la clave, todo", () => {
    expect(onboarding({ ...base, statuses: [null, status] })).toMatchObject({
      steps: { intro: true, install: true, redmine: false },
      pending: 1,
    });
    expect(onboarding({ ...base, trackerKeyValid: true, statuses: [status] }).pending).toBe(0);
  });

  it("«Antes de empezar» y «Terminar más tarde» vienen de la persona", () => {
    const marked = onboarding({ ...base, introAt: new Date(), dismissedAt: new Date() });
    expect(marked).toMatchObject({ steps: { intro: true }, pending: 2, dismissed: true });
  });
});
