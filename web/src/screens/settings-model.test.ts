import { describe, expect, it } from "vitest";
import { type Device, settingsHeadline } from "./settings-model.ts";

const NOW = new Date("2026-12-16T10:00:00Z");

const device = (over: Partial<Device> = {}): Device => ({
  id: "0193e2e0-0000-7000-8000-000000000801",
  label: "HIB-LT-04512",
  os: "windows",
  arch: "amd64",
  createdAt: "2026-12-01T08:00:00Z",
  connection: "online",
  status: {
    at: "2026-12-16T09:58:00Z",
    cliVersion: "0.6.0",
    collectors: [],
    discardedChannels: [],
    backfill: null,
  },
  ...over,
});

describe("titular de Ajustes: de lo que no se pudo leer no dice nada (D220)", () => {
  it("solo dice que Redmine recibe las horas si leyó la clave y vale", () => {
    expect(settingsHeadline("ok", [device()], NOW)).toEqual({
      title: "Todo al día.",
      lead: "Tus dispositivos envían y Redmine recibe tus horas.",
      tab: null,
    });
    for (const key of ["unread", "unavailable"] as const) {
      expect(settingsHeadline(key, [device()], NOW)).toEqual({
        title: "Todo al día.",
        lead: "Tus dispositivos envían.",
        tab: null,
      });
    }
  });

  it("sin leer los dispositivos no dice que no haya ninguno", () => {
    expect(settingsHeadline("ok", undefined, NOW)).toEqual({
      title: "Ajustes",
      lead: null,
      tab: "devices",
    });
    expect(settingsHeadline("ok", [], NOW).title).toBe("Aún no tienes dispositivos.");
  });

  it("lo que sí se leyó y pide algo se dice igual", () => {
    expect(settingsHeadline("missing", undefined, NOW).tab).toBe("account");
    expect(settingsHeadline("unread", [device({ connection: "offline" })], NOW).title).toContain(
      "no se conecta",
    );
  });
});
