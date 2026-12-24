import { describe, expect, it } from "vitest";
import {
  type CollectorStatus,
  connectionOf,
  type Device,
  type DeviceEntry,
  type DeviceId,
  type DeviceStatus,
  isOffline,
  isOlderVersion,
  needsAttention,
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
const collector = (
  state: CollectorStatus["state"],
  extra: Partial<CollectorStatus> = {},
): CollectorStatus => ({
  toolKind: "claude_code",
  detected: true,
  harnessVersion: "2.1.341",
  testedRange: null,
  state,
  reason: null,
  since: null,
  malformed: {},
  lastEventAt: null,
  ...extra,
});
const status = (when: Date, ...collectors: CollectorStatus[]): DeviceStatus => ({
  deviceId: device.id,
  at: when,
  cliVersion: "0.3.0",
  collectors,
  discardedChannels: [],
  rejected: null,
  doctor: null,
  backfill: null,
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

  it("una herramienta en pausa cuenta; una versión no probada no", () => {
    const entry = (c: CollectorStatus): DeviceEntry => ({ device, status: status(NOW, c) });
    expect(needsAttention(entry(collector("paused")), [], NOW, calendar)).toBe(true);
    expect(needsAttention(entry(collector("untested")), [], NOW, calendar)).toBe(false);
    expect(needsAttention(entry(collector("ok")), [], NOW, calendar)).toBe(false);
  });
});

describe("Relecturas (D104, D170)", () => {
  const withOpencode: DeviceEntry = {
    device: { ...device, id: "d-oc" as DeviceId },
    status: status(NOW, collector("ok", { toolKind: "opencode", harnessVersion: "2.4.3" })),
  };
  const claudeOnly: DeviceEntry = { device, status: status(NOW, collector("ok")) };
  const notDetected: DeviceEntry = {
    device: { ...device, id: "d-nd" as DeviceId },
    status: status(NOW, collector("ok", { toolKind: "opencode", detected: false })),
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
