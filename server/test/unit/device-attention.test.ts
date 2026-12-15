import { describe, expect, it } from "vitest";
import {
  type CollectorStatus,
  type Device,
  type DeviceId,
  type DeviceStatus,
  isOffline,
  needsAttention,
} from "../../src/modules/identity/domain/device.ts";
import type { Id } from "../../src/shared/kernel/index.ts";

const NOW = new Date("2026-12-11T10:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

const device: Device = {
  id: "d-1" as DeviceId,
  personId: "p-1" as Id<"Person">,
  label: "portátil",
  os: "linux",
  arch: "amd64",
  machineHash: "h",
  createdAt: hoursAgo(24 * 30),
  revokedAt: null,
};
const collector = (state: CollectorStatus["state"]): CollectorStatus => ({
  toolKind: "claude_code",
  detected: true,
  harnessVersion: "2.1.341",
  testedRange: null,
  state,
  reason: null,
  since: null,
  malformed: {},
  lastEventAt: null,
});
const status = (at: Date, ...collectors: CollectorStatus[]): DeviceStatus => ({
  deviceId: device.id,
  at,
  cliVersion: "0.1.2",
  collectors,
  discardedChannels: [],
  doctor: null,
  backfill: null,
});

describe("Dispositivos que cuentan en el menú (11 § 7)", () => {
  it("sin conexión: más de 48 h desde el último heartbeat", () => {
    expect(isOffline(device, status(hoursAgo(47)), NOW)).toBe(false);
    expect(isOffline(device, status(hoursAgo(49)), NOW)).toBe(true);
  });

  it("sin heartbeat nunca, cuenta desde el alta", () => {
    expect(isOffline({ ...device, createdAt: hoursAgo(2) }, null, NOW)).toBe(false);
    expect(isOffline(device, null, NOW)).toBe(true);
  });

  it("una herramienta en pausa cuenta; una versión no probada no", () => {
    expect(needsAttention(device, status(hoursAgo(1), collector("paused")), NOW)).toBe(true);
    expect(needsAttention(device, status(hoursAgo(1), collector("untested")), NOW)).toBe(false);
    expect(needsAttention(device, status(hoursAgo(1), collector("ok")), NOW)).toBe(false);
  });
});
