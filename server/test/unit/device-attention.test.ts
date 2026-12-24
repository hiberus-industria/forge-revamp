import { describe, expect, it } from "vitest";
import {
  connectionOf,
  type Device,
  type DeviceEntry,
  type DeviceId,
  type DeviceStatus,
  diaryDaysLeft,
  isOffline,
  isOlderVersion,
  needsAttention,
  type ToolReason,
  type ToolStatus,
} from "../../src/modules/identity/domain/device.ts";
import { resyncDeviceState, resyncTargets } from "../../src/modules/identity/domain/resync.ts";
import {
  isLate,
  missingCalendarYear,
  type SweepRun,
} from "../../src/modules/reporting/domain/server-health.ts";
import { type Day, type Id, workCalendar } from "../../src/shared/kernel/index.ts";

// Jueves 10 de diciembre de 2026, 10:00 en Madrid.
const NOW = new Date("2026-12-10T09:00:00Z");
const at = (iso: string) => new Date(iso);
const calendar = workCalendar([
  {
    year: 2026,
    defaultHours: [8.5, 8.5, 8.5, 8.5, 7, 0, 0],
    reducedHours: 7,
    holidays: new Set(["2026-12-08" as Day]),
    reduced: new Set<Day>(),
  },
]);

const device: Device = {
  id: "d-1" as DeviceId,
  personId: "p-1" as Id<"Person">,
  label: "portátil",
  os: "linux",
  arch: "amd64",
  machineHash: "h",
  createdAt: at("2026-11-01T10:00:00Z"),
  revokedAt: null,
};
const tool = (state: ToolStatus["state"], extra: Partial<ToolStatus> = {}): ToolStatus => ({
  toolKind: "claude_code",
  detected: true,
  version: "2.1.341",
  state,
  reason: null,
  since: null,
  malformed: {},
  lastUseAt: null,
  ...extra,
});
const status = (when: Date, ...tools: ToolStatus[]): DeviceStatus => ({
  deviceId: device.id,
  at: when,
  cliVersion: "0.3.0",
  tools,
  discardedChannels: [],
  rejected: null,
  doctor: null,
});

describe("«Sin conexión» en días laborables (D172)", () => {
  it("dos días laborables enteros sin heartbeat", () => {
    // Visto el lunes 7: el 8 es festivo y el miércoles 9 es el único laborable entero.
    expect(isOffline(device, status(at("2026-12-07T17:00:00Z")), NOW, calendar)).toBe(false);
    // Visto el viernes 4: lunes 7 y miércoles 9 enteros.
    expect(isOffline(device, status(at("2026-12-04T17:00:00Z")), NOW, calendar)).toBe(true);
  });

  it("un fin de semana no lo pone sin conexión", () => {
    const monday = new Date("2026-12-14T08:00:00Z");
    expect(isOffline(device, status(at("2026-12-11T17:00:00Z")), monday, calendar)).toBe(false);
  });

  it("sin heartbeat nunca, cuenta desde el alta", () => {
    const fresh = { ...device, createdAt: at("2026-12-09T08:00:00Z") };
    expect(isOffline(fresh, null, NOW, calendar)).toBe(false);
    expect(isOffline(device, null, NOW, calendar)).toBe(true);
  });

  it("otro dispositivo de la persona conectado lo deja en grafito, sin contar", () => {
    const wsl: DeviceEntry = { device, status: status(at("2026-12-01T10:00:00Z")) };
    const windows: DeviceEntry = {
      device: { ...device, id: "d-2" as DeviceId, os: "windows" },
      status: status(at("2026-12-10T08:00:00Z")),
    };
    const otherPerson: DeviceEntry = {
      device: { ...device, id: "d-3" as DeviceId, personId: "p-2" as Id<"Person"> },
      status: status(at("2026-12-10T08:00:00Z")),
    };
    expect(connectionOf(wsl, [wsl, windows], NOW, calendar)).toBe("covered");
    expect(needsAttention(wsl, [wsl, windows], NOW, calendar)).toBe(false);
    expect(connectionOf(wsl, [wsl, otherPerson], NOW, calendar)).toBe("offline");
    expect(needsAttention(wsl, [wsl, otherPerson], NOW, calendar)).toBe(true);
    expect(connectionOf(windows, [wsl, windows], NOW, calendar)).toBe("online");
  });

  it("una herramienta sin telemetría o con llamadas que faltan cuenta, salvo si va a otro sitio", () => {
    const counts = (t: ToolStatus) =>
      needsAttention({ device, status: status(NOW, tool("ok"), t) }, [], NOW, calendar);
    const problems: [ToolStatus["state"], ToolReason][] = [
      ["no_telemetry", "port_closed"],
      ["no_telemetry", "config_missing"],
      ["no_telemetry", "sessions_without_signals"],
      ["missing_calls", "no_tokens"],
      ["missing_calls", "sequence_gaps"],
    ];
    for (const [state, reason] of problems) expect(counts(tool(state, { reason }))).toBe(true);
    expect(counts(tool("no_telemetry", { reason: "managed" }))).toBe(false);
    expect(counts(tool("no_telemetry", { reason: "other_destination" }))).toBe(false);
    expect(counts(tool("ok"))).toBe(false);
    expect(counts(tool("no_telemetry", { reason: "port_closed", detected: false }))).toBe(false);
    // Combinaciones que el CLI no debería mandar: manda el estado.
    expect(counts(tool("no_telemetry"))).toBe(true);
    expect(counts(tool("ok", { reason: "no_tokens" }))).toBe(false);
  });
});

describe("Días que quedan de diario (D104)", () => {
  const left = (state: ToolStatus["state"], extra: Partial<ToolStatus>) =>
    diaryDaysLeft(tool(state, extra), NOW);

  it("30 menos los días enteros desde que llegan llamadas sin tokens", () => {
    const since = (iso: string) => left("missing_calls", { reason: "no_tokens", since: iso });
    expect(since("2026-12-10T08:00:00Z")).toBe(30);
    expect(since("2026-12-06T09:00:00Z")).toBe(26);
    expect(since("2026-10-01T09:00:00Z")).toBe(0);
    // Un reloj adelantado no da más días de los que guarda el diario.
    expect(since("2026-12-12T09:00:00Z")).toBe(30);
  });

  it("nada en lo que no se recupera del diario, o sin fecha", () => {
    const since = "2026-12-06T09:00:00Z";
    expect(left("missing_calls", { reason: "sequence_gaps", since })).toBeNull();
    expect(left("no_telemetry", { reason: "config_missing", since })).toBeNull();
    expect(left("missing_calls", { reason: "no_tokens" })).toBeNull();
  });
});

describe("Relecturas (D104, D170)", () => {
  const withOpencode: DeviceEntry = {
    device: { ...device, id: "d-oc" as DeviceId },
    status: status(NOW, tool("ok", { toolKind: "opencode", version: "2.4.3" })),
  };
  const claudeOnly: DeviceEntry = { device, status: status(NOW, tool("ok")) };
  const notDetected: DeviceEntry = {
    device: { ...device, id: "d-nd" as DeviceId },
    status: status(NOW, tool("ok", { toolKind: "opencode", detected: false })),
  };

  it("solo a los dispositivos con esa herramienta (y versión) en su último heartbeat", () => {
    const team = [withOpencode, claudeOnly, notDetected];
    expect(resyncTargets({ toolKind: "opencode", toolVersion: null }, team)).toEqual(["d-oc"]);
    expect(resyncTargets({ toolKind: "opencode", toolVersion: "2.4.3" }, team)).toEqual(["d-oc"]);
    expect(resyncTargets({ toolKind: "opencode", toolVersion: "2.5.0" }, team)).toEqual([]);
  });

  it("hecha, Forge antiguo, fuera o pendiente", () => {
    const row = { deviceId: device.id, deliveredAt: null, doneAt: null };
    expect(resyncDeviceState({ ...row, doneAt: NOW }, claudeOnly, "0.3.0", NOW)).toBe("done");
    expect(resyncDeviceState(row, claudeOnly, "0.3.0", NOW)).toBe("pending");
    expect(resyncDeviceState(row, claudeOnly, "0.4.0", NOW)).toBe("old_cli");
    expect(resyncDeviceState(row, null, "0.3.0", NOW)).toBe("gone");
    const stale = { device, status: status(at("2026-11-20T10:00:00Z")) };
    expect(resyncDeviceState(row, stale, "0.3.0", NOW)).toBe("gone");
  });

  it("compara versiones X.Y.Z; una que no se entiende no es antigua", () => {
    expect(isOlderVersion("0.2.9", "0.3.0")).toBe(true);
    expect(isOlderVersion("0.10.0", "0.9.0")).toBe(false);
    expect(isOlderVersion("dev", "0.3.0")).toBe(false);
  });
});

describe("Barridos atrasados (D105, D171)", () => {
  const rule = { job: "valuation.value", lateAfterMinutes: 15, required: true };
  const run = (minutesAgo: number | null): SweepRun => ({
    job: rule.job,
    lastStartedAt: NOW,
    lastFinishedAt: null,
    lastSucceededAt: minutesAgo === null ? null : new Date(NOW.getTime() - minutesAgo * 60_000),
    processed: 0,
    error: null,
  });

  it("sin terminar bien en su plazo o con pendientes sin motivo", () => {
    expect(isLate(rule, run(10), NOW, 0)).toBe(false);
    expect(isLate(rule, run(20), NOW, 0)).toBe(true);
    expect(isLate(rule, run(null), NOW, 0)).toBe(true);
    expect(isLate(rule, null, NOW, 0)).toBe(true);
    expect(isLate(rule, run(1), NOW, 3)).toBe(true);
  });

  it("calendario del año siguiente, desde el 1 de noviembre", () => {
    expect(missingCalendarYear("2026-10-31", () => false)).toBeNull();
    expect(missingCalendarYear("2026-11-01", () => false)).toBe(2027);
    expect(missingCalendarYear("2026-12-10", (y) => y === 2027)).toBeNull();
  });
});
