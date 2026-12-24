import { describe, expect, it } from "vitest";
import type { DeviceId, DeviceStatus } from "../../src/modules/identity/domain/device.ts";
import { onboarding } from "../../src/modules/identity/domain/onboarding.ts";

const status = (backfill: DeviceStatus["backfill"]): DeviceStatus => ({
  deviceId: "d1" as DeviceId,
  at: new Date("2026-12-15T09:00:00Z"),
  cliVersion: "0.9.0",
  collectors: [],
  discardedChannels: [],
  rejected: null,
  doctor: null,
  backfill,
});

const base = { introAt: null, dismissedAt: null, statuses: [], trackerKeyValid: false };

describe("Primeros pasos (D168, D169)", () => {
  it("sin nada hecho faltan los cuatro", () => {
    expect(onboarding(base)).toEqual({
      steps: { intro: false, install: false, redmine: false, month: false },
      pending: 4,
      dismissed: false,
    });
  });

  it("un dispositivo registrado sin heartbeat no cuenta como instalado", () => {
    expect(onboarding({ ...base, statuses: [null] }).steps.install).toBe(false);
  });

  it("con heartbeat, la instalación y «Antes de empezar» salen hechas; el mes, solo al terminar", () => {
    const running = onboarding({
      ...base,
      statuses: [status({ since: "2026-12-01", doneAt: null })],
    });
    expect(running.steps).toEqual({ intro: true, install: true, redmine: false, month: false });
    const old = onboarding({ ...base, statuses: [status(null)] });
    expect(old.steps.month).toBe(false);
    const done = onboarding({
      ...base,
      trackerKeyValid: true,
      statuses: [null, status({ since: "2026-12-01", doneAt: "2026-12-15T09:30:00Z" })],
    });
    expect(done).toMatchObject({ pending: 0 });
  });

  it("«Antes de empezar» y «Terminar más tarde» vienen de la persona", () => {
    const marked = onboarding({ ...base, introAt: new Date(), dismissedAt: new Date() });
    expect(marked).toMatchObject({ steps: { intro: true }, pending: 3, dismissed: true });
  });
});
