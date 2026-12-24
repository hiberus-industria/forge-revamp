import { describe, expect, it } from "vitest";
import {
  type Device,
  type DeviceTool,
  deviceState,
  deviceStateText,
  deviceTone,
  isProblem,
  settingsHeadline,
  toolState,
} from "./settings-model.ts";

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
    tools: [],
    discardedChannels: [],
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

describe("dispositivo que nunca se ha conectado: cuenta desde su alta (D172)", () => {
  // Alta el viernes 11; el miércoles 16 han pasado enteros el lunes y el martes.
  const never = (connection: Device["connection"]) =>
    device({ createdAt: "2026-12-11T08:00:00Z", status: null, connection });

  it("recién añadido, se le espera: en hueco y sin decir que ya se conecta", () => {
    const state = deviceState(never("online"), NOW);
    expect(deviceStateText(state)).toBe("Esperando su primera señal");
    expect([isProblem(state), deviceTone(state)]).toEqual([false, "quiet"]);
    for (const key of ["ok", "unread"] as const) {
      expect(settingsHeadline(key, [device(), never("online")], NOW)).toEqual({
        title: "Todo al día.",
        lead: "Tu HIB-LT-04512 aún no ha enviado su primera señal.",
        tab: null,
      });
    }
  });

  it("si el servidor lo da sin conexión, es un problema, como en el menú y en Salud", () => {
    const state = deviceState(never("offline"), NOW);
    expect(deviceStateText(state)).toBe("Sin conexión desde el viernes\u00a011");
    expect([isProblem(state), deviceTone(state)]).toEqual([true, "bad"]);
    expect(settingsHeadline("ok", [never("offline")], NOW)).toMatchObject({
      title: "Tu HIB-LT-04512 no se conecta desde el viernes\u00a011.",
      tab: "devices",
    });
  });

  it("con otro dispositivo que sí se conecta, se dice sin contar", () => {
    const state = deviceState(never("covered"), NOW);
    expect(deviceStateText(state)).toBe("Sin conexión desde el viernes\u00a011");
    expect([isProblem(state), deviceTone(state)]).toEqual([false, "quiet"]);
  });
});

describe("herramientas que no llegan (11 § 7, D104)", () => {
  const tool = (over: Partial<DeviceTool> = {}): DeviceTool => ({
    toolKind: "claude_code",
    detected: true,
    version: "2.1.341",
    state: "ok",
    reason: null,
    since: null,
    malformed: {},
    lastUseAt: null,
    diaryDaysLeft: null,
    ...over,
  });
  const since = "2026-12-15T08:00:00Z";
  const withTool = (t: DeviceTool) =>
    device({
      status: { at: NOW.toISOString(), cliVersion: "0.6.0", tools: [t], discardedChannels: [] },
    });

  it("sin telemetría o con llamadas que faltan es un problema y sale en el titular", () => {
    const silent = tool({ state: "no_telemetry", reason: "port_closed", since });
    const d = withTool(silent);
    const state = deviceState(d, NOW);
    expect([isProblem(state), deviceTone(state)]).toEqual([true, "bad"]);
    expect(deviceStateText(state)).toBe(
      "No llega la telemetría de Claude Code desde el martes\u00a015",
    );
    expect(toolState(silent)).toEqual({ text: "No llega telemetría desde el 15", problem: true });
    expect(settingsHeadline("ok", [d], NOW)).toEqual({
      title: "No llega la telemetría de Claude Code en tu HIB-LT-04512 desde el martes\u00a015.",
      lead: null,
      tab: "devices",
    });
    const missing = withTool(tool({ state: "missing_calls", reason: "no_tokens", since }));
    expect(deviceStateText(deviceState(missing, NOW))).toBe(
      "Faltan llamadas de Claude Code desde el martes\u00a015",
    );
  });

  it("la que va a otro sitio se ve sin contar, y una combinación rara no rompe nada", () => {
    for (const reason of ["managed", "other_destination"] as const) {
      const elsewhere = tool({ state: "no_telemetry", reason, since });
      expect(toolState(elsewhere)).toEqual({
        text: "No llega telemetría desde el 15",
        problem: false,
      });
      expect(isProblem(deviceState(withTool(elsewhere), NOW))).toBe(false);
    }
    const odd = tool({ state: "missing_calls" });
    expect(toolState(odd)).toEqual({ text: "Faltan llamadas", problem: true });
    expect(deviceStateText(deviceState(withTool(odd), NOW))).toBe("Faltan llamadas de Claude Code");
  });
});
