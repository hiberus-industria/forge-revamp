// La parte de Salud que es de identity (D105): herramientas en uso, dispositivos con problemas y
// relecturas (D104, D170, D172). Las pide un manager.
import type { AuditRecorder } from "../../../shared/audit/index.ts";
import {
  type Clock,
  err,
  newId,
  ok,
  type Result,
  type WorkCalendar,
} from "../../../shared/kernel/index.ts";
import {
  connectionOf,
  type DeviceId,
  type DeviceOs,
  type DeviceStatus,
  diaryDaysLeft,
  isOlderVersion,
  isToolProblem,
  needsAttention,
  needsReview,
  type RejectedUsage,
  recentRejected,
  type ToolReason,
  type ToolState,
} from "../domain/device.ts";
import type { PersonId } from "../domain/person.ts";
import {
  type ResyncDeviceState,
  type ResyncRequestRecord,
  type ResyncSpec,
  resyncDeviceState,
  resyncTargets,
} from "../domain/resync.ts";
import type { DeviceRepository, StoredResync, TeamDevice } from "./ports.ts";

/** Las peticiones que se muestran en Salud. */
const RECENT_RESYNCS = 20;

/** Un dispositivo al que no le llega bien una herramienta. */
export interface AffectedDevice {
  readonly deviceId: DeviceId;
  readonly deviceLabel: string;
  readonly personId: string;
  readonly personName: string;
  readonly since: Date;
  /** Días que el diario aún guarda lo que llegó sin tokens; nulo en lo demás (D104). */
  readonly diaryDaysLeft: number | null;
}

/** Una herramienta en uso en el equipo, con una versión, un estado y un motivo (D104, 11 § 7). */
export interface ToolHealth {
  readonly toolKind: string;
  readonly version: string | null;
  readonly state: ToolState;
  readonly reason: ToolReason | null;
  readonly devices: number;
  readonly malformed: number;
  /** Cuenta como problema: no va a otro sitio porque la persona o su empresa lo decidió. */
  readonly problem: boolean;
  /** Vacío en `ok`. */
  readonly affected: readonly AffectedDevice[];
}

export type DeviceProblem =
  | { readonly kind: "offline"; readonly since: Date }
  | { readonly kind: "old_cli"; readonly cliVersion: string }
  | { readonly kind: "doctor"; readonly checks: readonly string[] }
  | {
      readonly kind: "discarded";
      readonly channels: readonly {
        readonly toolKind: string;
        readonly providerRaw: string;
        readonly count: number;
      }[];
    }
  | { readonly kind: "rejected"; readonly usages: readonly RejectedUsage[] };

export interface ProblemDevice {
  readonly deviceId: DeviceId;
  readonly label: string;
  readonly os: DeviceOs;
  readonly personId: string;
  readonly personName: string;
  readonly lastSeenAt: Date | null;
  readonly problems: readonly DeviceProblem[];
}

export interface ResyncMissing {
  readonly deviceId: DeviceId;
  readonly deviceLabel: string;
  readonly personName: string;
  readonly state: Exclude<ResyncDeviceState, "done" | "gone">;
  readonly deliveredAt: Date | null;
}

export interface ResyncProgress extends ResyncRequestRecord {
  readonly requestedByName: string;
  readonly done: number;
  /** Los que cuentan: hechos, pendientes y con Forge antiguo (D170). */
  readonly total: number;
  readonly missing: readonly ResyncMissing[];
}

export interface TeamHealth {
  readonly tools: readonly ToolHealth[];
  readonly devices: readonly ProblemDevice[];
  readonly resyncs: readonly ResyncProgress[];
  /** Lo que suma al contador de Salud: sin conexión o con una herramienta que no llega (D105, D172). */
  readonly attention: number;
  /** Herramientas que se pueden releer: las que conoce el servidor y las que hay en uso (D104). */
  readonly rereadable: readonly string[];
  /** `FORGE_MIN_CLI_VERSION`: la versión mínima que se propone al pedir una relectura. */
  readonly minCliVersion: string;
}

export type ResyncError = "no_devices";

export interface TeamHealthService {
  report(): Promise<TeamHealth>;
  requestResync(
    by: { readonly id: PersonId; readonly name: string },
    spec: ResyncSpec,
  ): Promise<Result<ResyncProgress, ResyncError>>;
}

/**
 * Comprobaciones de `doctor` que fallan (`DoctorReport.checks`), sin interpretar el resto y sin la
 * de una herramienta que ya sale por revisar (11 § 12).
 */
const failedChecks = (status: DeviceStatus | null): string[] => {
  const checks = status?.doctor?.checks;
  if (!Array.isArray(checks)) return [];
  const reviewed = new Set(status?.tools.filter(needsReview).map((t) => `tool.${t.toolKind}`));
  return checks.flatMap((c: unknown) =>
    typeof c === "object" &&
    c !== null &&
    "status" in c &&
    c.status === "fail" &&
    "id" in c &&
    typeof c.id === "string" &&
    !reviewed.has(c.id)
      ? [c.id]
      : [],
  );
};

/** Lo más urgente primero (11 § 7): sin telemetría, con llamadas que faltan, a otro sitio y al día. */
const rankOf = (t: ToolHealth): number => {
  if (t.state === "ok") return 3;
  if (!t.problem) return 2;
  return t.state === "no_telemetry" ? 0 : 1;
};

const fewestDays = (t: ToolHealth): number =>
  Math.min(...t.affected.map((a) => a.diaryDaysLeft ?? Infinity));

/** Una fila por herramienta, versión, estado y motivo de las detectadas (11 § 7). */
const toolsOf = (team: readonly TeamDevice[], now: Date): ToolHealth[] => {
  const groups = new Map<string, ToolHealth>();
  for (const { device, status, personName } of team) {
    for (const tool of status?.tools ?? []) {
      if (!tool.detected) continue;
      const reason = tool.state === "ok" ? null : tool.reason;
      const key = [tool.toolKind, tool.version, tool.state, reason].join("|");
      const prev = groups.get(key);
      const affected: AffectedDevice = {
        deviceId: device.id,
        deviceLabel: device.label,
        personId: device.personId,
        personName,
        // Sin fecha (el servidor no exige que case con el estado), la del heartbeat.
        since: tool.since ? new Date(tool.since) : (status?.at ?? now),
        diaryDaysLeft: diaryDaysLeft(tool, now),
      };
      groups.set(key, {
        toolKind: tool.toolKind,
        version: tool.version,
        state: tool.state,
        reason,
        devices: (prev?.devices ?? 0) + 1,
        malformed:
          (prev?.malformed ?? 0) + Object.values(tool.malformed).reduce((a, b) => a + b, 0),
        problem: isToolProblem(tool),
        affected: needsReview(tool) ? [...(prev?.affected ?? []), affected] : [],
      });
    }
  }
  return [...groups.values()].sort(
    (a, b) =>
      rankOf(a) - rankOf(b) ||
      fewestDays(a) - fewestDays(b) ||
      a.toolKind.localeCompare(b.toolKind) ||
      (b.version ?? "").localeCompare(a.version ?? "", "es", { numeric: true }),
  );
};

const problemsOf = (
  entry: TeamDevice,
  team: readonly TeamDevice[],
  now: Date,
  calendar: WorkCalendar,
  minCliVersion: string,
): DeviceProblem[] => {
  const { device, status } = entry;
  const problems: DeviceProblem[] = [];
  if (connectionOf(entry, team, now, calendar) === "offline") {
    problems.push({ kind: "offline", since: status?.at ?? device.createdAt });
  }
  if (status && isOlderVersion(status.cliVersion, minCliVersion)) {
    problems.push({ kind: "old_cli", cliVersion: status.cliVersion });
  }
  const checks = failedChecks(status);
  if (checks.length > 0) problems.push({ kind: "doctor", checks });
  const channels = (status?.discardedChannels ?? []).filter((c) => c.count > 0);
  if (channels.length > 0) problems.push({ kind: "discarded", channels });
  const usages = recentRejected(status, now);
  if (usages.length > 0) problems.push({ kind: "rejected", usages });
  return problems;
};

const progressOf = (
  stored: StoredResync,
  team: ReadonlyMap<DeviceId, TeamDevice>,
  now: Date,
): ResyncProgress => {
  let done = 0;
  let total = 0;
  const missing: ResyncMissing[] = [];
  for (const row of stored.devices) {
    const entry = team.get(row.deviceId) ?? null;
    const state = resyncDeviceState(row, entry, stored.request.minCliVersion, now);
    if (state === "gone") continue;
    total++;
    if (state === "done") {
      done++;
      continue;
    }
    if (entry) {
      missing.push({
        deviceId: row.deviceId,
        deviceLabel: entry.device.label,
        personName: entry.personName,
        state,
        deliveredAt: row.deliveredAt,
      });
    }
  }
  return { ...stored.request, requestedByName: stored.requestedByName, done, total, missing };
};

export const teamHealth = (deps: {
  repository: DeviceRepository;
  audit: AuditRecorder;
  clock: Clock;
  calendar: WorkCalendar;
  minCliVersion: string;
  /** Herramientas que conoce el servidor, para el formulario de relectura. */
  knownTools: readonly string[];
}): TeamHealthService => {
  const { repository, clock, calendar } = deps;
  return {
    async report() {
      const now = clock.now();
      const team = await repository.listAllActive();
      const byId = new Map(team.map((t) => [t.device.id, t]));
      const resyncs = await repository.recentResyncs(RECENT_RESYNCS);
      const inUse = team.flatMap((t) => (t.status?.tools ?? []).map((tool) => tool.toolKind));
      return {
        tools: toolsOf(team, now),
        devices: team
          .map((entry) => ({
            deviceId: entry.device.id,
            label: entry.device.label,
            os: entry.device.os,
            personId: entry.device.personId,
            personName: entry.personName,
            lastSeenAt: entry.status?.at ?? null,
            problems: problemsOf(entry, team, now, calendar, deps.minCliVersion),
          }))
          .filter((d) => d.problems.length > 0),
        resyncs: resyncs.map((r) => progressOf(r, byId, now)),
        attention: team.filter((entry) => needsAttention(entry, team, now, calendar)).length,
        rereadable: [...new Set([...deps.knownTools, ...inUse])].sort(),
        minCliVersion: deps.minCliVersion,
      };
    },

    async requestResync(by, spec) {
      const team = await repository.listAllActive();
      const targets = resyncTargets(spec, team);
      if (targets.length === 0) return err("no_devices");
      const now = clock.now();
      const request: ResyncRequestRecord = {
        ...spec,
        id: newId<"ResyncRequest">(),
        requestedBy: by.id,
        requestedAt: now,
      };
      await repository.createResync(request, targets);
      await deps.audit.record({
        actorPersonId: by.id,
        action: "identity.requestResync",
        entityType: "resync_request",
        entityId: request.id,
        payload: { ...spec, devices: targets.length },
      });
      const devices = targets.map((deviceId) => ({ deviceId, deliveredAt: null, doneAt: null }));
      return ok(
        progressOf(
          { request, requestedByName: by.name, devices },
          new Map(team.map((t) => [t.device.id, t])),
          now,
        ),
      );
    },
  };
};
