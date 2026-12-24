import { describe, expect, it } from "vitest";
import {
  ago,
  type Device,
  type DeviceTool,
  deviceState,
  deviceStateText,
  deviceTone,
  isProblem,
  noToolsText,
  otherConnected,
  settingsAdvice,
  settingsHeadline,
  toolAdvice,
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
      lead: "Tus dispositivos se conectan y Redmine recibe tus horas.",
      tab: null,
    });
    for (const key of ["unread", "unavailable"] as const) {
      expect(settingsHeadline(key, [device()], NOW)).toEqual({
        title: "Todo al día.",
        lead: "Tus dispositivos se conectan.",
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
    expect(settingsHeadline("unread", [device({ connection: "offline" })], NOW)).toEqual({
      title: "Tu HIB-LT-04512 no se conecta desde el miércoles\u00a016.",
      lead: "Lo que Forge haya guardado en él llegará cuando vuelva.",
      tab: "devices",
    });
  });
});

describe("otro dispositivo que sí se conecta (D172)", () => {
  it("vale el que está en línea; ni él mismo ni uno que aún no se ha conectado", () => {
    const off = device({ connection: "covered" });
    const on = device({ id: "0193e2e0-0000-7000-8000-000000000802" });
    expect(otherConnected([off, on], off.id)).toBe(on);
    expect(otherConnected([off, { ...on, status: null }], off.id)).toBeNull();
  });
});

describe("dispositivo que nunca se ha conectado: cuenta desde su alta (D172)", () => {
  // Alta el viernes 11; el miércoles 16 han pasado enteros el lunes y el martes.
  const never = (connection: Device["connection"]) =>
    device({ createdAt: "2026-12-11T08:00:00Z", status: null, connection });

  it("recién añadido, se le espera: en hueco y sin decir que ya se conecta", () => {
    const state = deviceState(never("online"), NOW);
    expect(deviceStateText(state, NOW)).toBe("Esperando su primera señal");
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
    expect(deviceStateText(state, NOW)).toBe("Sin conexión desde el viernes\u00a011");
    expect([isProblem(state), deviceTone(state)]).toEqual([true, "bad"]);
    expect(settingsHeadline("ok", [never("offline")], NOW)).toMatchObject({
      title: "Tu HIB-LT-04512 no se conecta desde el viernes\u00a011.",
      tab: "devices",
    });
  });

  it("con otro dispositivo que sí se conecta, se dice sin contar", () => {
    const state = deviceState(never("covered"), NOW);
    expect(deviceStateText(state, NOW)).toBe("Sin conexión desde el viernes\u00a011");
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
    expect(deviceStateText(state, NOW)).toBe(
      "No llega la telemetría de Claude Code desde el martes\u00a015",
    );
    expect(toolState(silent, NOW)).toEqual({
      text: "No llega telemetría desde el 15",
      tone: "bad",
    });
    expect(settingsHeadline("ok", [d], NOW)).toEqual({
      title: "No llega la telemetría de Claude Code en tu HIB-LT-04512 desde el martes\u00a015.",
      lead: null,
      tab: "devices",
    });
    const missing = withTool(tool({ state: "missing_calls", reason: "no_tokens", since }));
    expect(deviceStateText(deviceState(missing, NOW), NOW)).toBe(
      "Faltan llamadas de Claude Code desde el martes\u00a015",
    );
  });

  it("la que va a otro sitio se ve sin contar, y una combinación rara no rompe nada", () => {
    for (const reason of ["managed", "other_destination"] as const) {
      const elsewhere = tool({ state: "no_telemetry", reason, since });
      expect(toolState(elsewhere, NOW)).toEqual({
        text: "No llega telemetría desde el 15",
        tone: "quiet",
      });
      expect(deviceState(withTool(elsewhere), NOW).kind).toBe("ok");
      expect(settingsHeadline("ok", [withTool(elsewhere)], NOW).title).toBe("Todo al día.");
    }
    const odd = tool({ state: "missing_calls" });
    expect(toolState(odd, NOW)).toEqual({ text: "Faltan llamadas", tone: "bad" });
    expect(deviceStateText(deviceState(withTool(odd), NOW), NOW)).toBe(
      "Faltan llamadas de Claude Code",
    );
    expect(settingsAdvice(odd)).toEqual({
      text: "Compruébalo en él con:",
      command: "forge doctor",
    });
    expect(toolAdvice(odd, "health")).toEqual({
      text: "Que lo compruebe en él con:",
      command: "forge doctor",
    });
  });

  it("sin conexión va antes que la herramienta, y la herramienta antes que «Sin uso»", () => {
    const silent = tool({
      state: "no_telemetry",
      reason: "config_missing",
      since,
      lastUseAt: "2026-12-01T08:00:00Z",
    });
    const d = withTool(silent);
    expect(deviceState(d, NOW).kind).toBe("tool");
    expect(deviceState({ ...d, connection: "offline" }, NOW).kind).toBe("offline");
    expect(deviceState(withTool({ ...silent, detected: false }), NOW).kind).toBe("idle");
  });

  it("con otro equipo conectado no cuenta estar sin conexión, pero sí la herramienta que no llega", () => {
    const silent = tool({ state: "no_telemetry", reason: "config_missing", since });
    const wsl: Device = { ...withTool(silent), connection: "covered", label: "WSL" };
    const windows = device({ id: "0193e2e0-0000-7000-8000-000000000802" });
    const state = deviceState(wsl, NOW);
    expect([state.kind, isProblem(state), deviceTone(state)]).toEqual(["tool", true, "bad"]);
    expect(settingsHeadline("ok", [windows, wsl], NOW)).toMatchObject({
      title: "No llega la telemetría de Claude Code en tu WSL desde el martes\u00a015.",
      tab: "devices",
    });
    const fine: Device = { ...withTool(tool()), connection: "covered" };
    expect([deviceState(fine, NOW).kind, isProblem(deviceState(fine, NOW))]).toEqual([
      "covered",
      false,
    ]);
    expect(settingsHeadline("ok", [windows, fine], NOW).title).toBe("Todo al día.");
  });

  it("una fecha de otro mes dice su mes", () => {
    const now = new Date("2026-12-24T10:00:00Z");
    const october = "2026-10-15T08:00:00Z";
    const silent = tool({ state: "no_telemetry", reason: "port_closed", since: october });
    expect(toolState(tool({ lastUseAt: october }), now).text).toBe("Último uso el 15 de octubre");
    expect(toolState(silent, now).text).toBe("No llega telemetría desde el 15 de octubre");
    expect(settingsHeadline("ok", [withTool(silent)], now).title).toBe(
      "No llega la telemetría de Claude Code en tu HIB-LT-04512 desde el 15 de octubre.",
    );
    expect(deviceStateText({ kind: "idle", since: october }, now)).toBe(
      "Sin uso desde el 15 de octubre",
    );
    expect(deviceStateText({ kind: "covered", since: october }, now)).toBe(
      "Sin conexión desde el 15 de octubre",
    );
    // El mismo mes de otro año tampoco es este. El mes es el de Madrid.
    expect(ago("2025-12-15T08:00:00Z", now)).toBe("el 15 de diciembre");
    expect(ago("2026-11-30T23:30:00Z", now)).toBe("el martes\u00a01");
  });

  it("sin ninguna que enseñar, dice por qué", () => {
    expect(noToolsText(device({ status: null }))).toBe("Aún no ha enviado su primera señal.");
    expect(noToolsText(withTool(tool({ detected: false })))).toBe(
      "No ha encontrado ninguna herramienta de IA.",
    );
    // Un Forge anterior no manda ninguna.
    expect(noToolsText(device())).toBe("Sin herramientas que enseñar todavía.");
  });

  it("con varias, se dice la que no envía nada, esté donde esté", () => {
    const d = withTool(tool({ state: "missing_calls", reason: "no_tokens", since }));
    const silent = tool({ toolKind: "codex", state: "no_telemetry", reason: "port_closed", since });
    d.status?.tools.push(silent);
    expect(deviceState(d, NOW)).toEqual({ kind: "tool", tool: silent });
  });

  it("al día dice cuándo fue el último uso; sin ninguno, que quizá haya que reiniciarla", () => {
    const used = tool({ lastUseAt: "2026-12-16T08:00:00Z" });
    expect(toolState(used, NOW)).toEqual({ text: "Último uso hace 2 h", tone: "good" });
    expect(settingsAdvice(used)).toBeNull();
    expect(toolState(tool(), NOW)).toEqual({ text: "Sin usos todavía", tone: "quiet" });
    const hint = (toolKind: string) => settingsAdvice(tool({ toolKind }))?.text;
    expect(hint("codex")).toBe(
      "Si ya estaba abierta al activar Forge, ciérrala y vuelve a abrirla.",
    );
    expect(hint("copilot_cli")).toBe(
      "Si ya tenías un terminal abierto al activar Forge, cierra su aplicación y vuelve a abrirla.",
    );
    expect(hint("copilot_vscode")).toBe(
      "Si VS Code ya estaba abierto al activar Forge, ciérralo y vuelve a abrirlo.",
    );
    expect(hint("opencode")).toBeUndefined();
  });

  it("qué hacer sale de su motivo, en Ajustes y en Salud", () => {
    const advice = (reason: DeviceTool["reason"], over: Partial<DeviceTool> = {}) => {
      const t = tool({ state: "no_telemetry", reason, since, ...over });
      return [settingsAdvice(t), toolAdvice(t, "health")];
    };
    const fix = "forge doctor --fix";
    for (const reason of ["config_missing", "port_closed"] as const) {
      expect(advice(reason)).toEqual([
        { text: "Ejecuta forge doctor --fix en él." },
        { text: "Se repara en él con:", command: fix },
      ]);
    }
    expect(advice("sessions_without_signals")).toEqual([
      {
        text: "Cierra Claude Code y vuelve a abrirla. Si sigue igual, ejecuta forge doctor --fix en él.",
      },
      {
        text: "Hay que cerrar Claude Code y volver a abrirla. Si sigue igual, se repara en él con:",
        command: fix,
      },
    ]);
    expect(advice("sessions_without_signals", { toolKind: "copilot_cli" })).toEqual([
      {
        text: "Cierra la aplicación del terminal y VS Code y vuelve a abrirlos. Si sigue igual, ejecuta forge doctor --fix en él.",
      },
      {
        text: "Hay que cerrar la aplicación del terminal y VS Code y volver a abrirlos. Si sigue igual, se repara en él con:",
        command: fix,
      },
    ]);
    expect(advice("sessions_without_signals", { toolKind: "copilot_vscode" })).toEqual([
      {
        text: "Cierra VS Code y vuelve a abrirlo. Si sigue igual, ejecuta forge doctor --fix en él.",
      },
      {
        text: "Hay que cerrar VS Code y volver a abrirlo. Si sigue igual, se repara en él con:",
        command: fix,
      },
    ]);
    expect(advice("other_destination")).toEqual([
      { text: "Envías la telemetría de Claude Code a otro sitio: ese uso no se cuenta." },
      { text: "La persona envía la telemetría de Claude Code a otro sitio: ese uso no se cuenta." },
    ]);
    expect(advice("managed")).toEqual([
      { text: "La telemetría de Claude Code la configura tu empresa: ese uso no se cuenta." },
      { text: "La telemetría de Claude Code la configura la empresa: ese uso no se cuenta." },
    ]);
    expect(advice("sequence_gaps")).toEqual([
      {
        text: "Algunas señales no llegaron y no se pueden recuperar. Compruébalo en él con:",
        command: "forge doctor",
      },
      {
        text: "Algunas señales no llegaron y no se pueden recuperar. Que lo compruebe en él con:",
        command: "forge doctor",
      },
    ]);
  });

  it("sin tokens, lo que queda de diario; si no se sabe, no se dice", () => {
    const own = (diaryDaysLeft: number | null) =>
      settingsAdvice(
        tool({ state: "missing_calls", reason: "no_tokens", since, diaryDaysLeft }),
      )?.text.replace(" Se corrige con una versión nueva de Forge.", "");
    expect(own(26)).toBe(
      "Forge guarda 26 días más lo que reconoció de las señales: al corregirlo se recupera lo que se pueda.",
    );
    expect(own(1)).toMatch(/^Forge guarda 1 día más/);
    expect(own(0)).toBe("Lo más antiguo guardado ya se ha borrado.");
    expect(own(null)).toBe("Se corrige con una versión nueva de Forge.");
    expect(
      toolAdvice({ toolKind: "codex", reason: "no_tokens", diaryDaysLeft: null }, "health"),
    ).toEqual({ text: "Se corrige con una versión nueva de Forge. Después, pide una relectura." });
  });
});
