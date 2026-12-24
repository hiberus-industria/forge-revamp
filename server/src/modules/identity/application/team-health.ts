// La parte de Salud que es de identity (D105): versiones de cada harness en uso, dispositivos con
// problemas y relecturas (D104, D170, D172). Las pide un manager.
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
  type CollectorStatus,
  connectionOf,
  type DeviceId,
  type DeviceOs,
  isOlderVersion,
  needsAttention,
  type RejectedUsage,
  recentRejected,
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

const DAY_MS = 24 * 60 * 60 * 1000;
/** Las peticiones que se muestran en Salud. */
const RECENT_RESYNCS = 20;

export interface PausedDevice {
  readonly deviceId: DeviceId;
  readonly deviceLabel: string;
  readonly personId: string;
  readonly personName: string;
  readonly since: Date;
  /** Días que quedan antes de que el harness borre lo no leído; nulo si no borra (D105). */
  readonly daysLeft: number | null;
}

/** Una versión de un harness en uso en el equipo (D104). */
export interface HarnessVersion {
  readonly toolKind: string;
  readonly harnessVersion: string | null;
  readonly devices: number;
  /** El peor estado de sus dispositivos: en pausa > sin probar > al día. */
  readonly state: CollectorStatus["state"];
  readonly testedMax: string | null;
  readonly malformed: number;
  readonly retentionDays: number | null;
  readonly paused: readonly PausedDevice[];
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
  readonly versions: readonly HarnessVersion[];
  readonly devices: readonly ProblemDevice[];
  readonly resyncs: readonly ResyncProgress[];
  /** Lo que suma al contador de Salud: sin conexión o con un recolector en pausa (D105, D172). */
  readonly attention: number;
  /** Herramientas que se pueden releer (no Copilot en VS Code, D104). */
  readonly rereadable: readonly string[];
  /** `FORGE_MIN_CLI_VERSION`: la versión mínima que se propone al pedir una relectura. */
  readonly minCliVersion: string;
}

export type ResyncError = "not_rereadable" | "no_devices";

export interface TeamHealthService {
  report(): Promise<TeamHealth>;
  requestResync(
    by: { readonly id: PersonId; readonly name: string },
    spec: ResyncSpec,
  ): Promise<Result<ResyncProgress, ResyncError>>;
}

const STATE_RANK: Record<CollectorStatus["state"], number> = { ok: 0, untested: 1, paused: 2 };

/** Comprobaciones de `doctor` que fallan (`DoctorReport.checks`), sin interpretar el resto. */
const failedChecks = (doctor: Readonly<Record<string, unknown>> | null): string[] => {
  const checks = doctor?.checks;
  if (!Array.isArray(checks)) return [];
  return checks.flatMap((c: unknown) =>
    typeof c === "object" &&
    c !== null &&
    "status" in c &&
    c.status === "fail" &&
    "id" in c &&
    typeof c.id === "string"
      ? [c.id]
      : [],
  );
};

const versionsOf = (
  team: readonly TeamDevice[],
  now: Date,
  retentionDays: (toolKind: string) => number | null,
): HarnessVersion[] => {
  const groups = new Map<string, { key: HarnessVersion; paused: PausedDevice[] }>();
  for (const { device, status, personName } of team) {
    for (const c of status?.collectors ?? []) {
      if (!c.detected) continue;
      const id = `${c.toolKind}|${c.harnessVersion ?? ""}`;
      const retention = retentionDays(c.toolKind);
      const prev = groups.get(id);
      const malformed = Object.values(c.malformed).reduce((a, b) => a + b, 0);
      const key: HarnessVersion = {
        toolKind: c.toolKind,
        harnessVersion: c.harnessVersion,
        devices: (prev?.key.devices ?? 0) + 1,
        state: prev && STATE_RANK[prev.key.state] >= STATE_RANK[c.state] ? prev.key.state : c.state,
        testedMax: prev?.key.testedMax ?? c.testedRange?.max ?? null,
        malformed: (prev?.key.malformed ?? 0) + malformed,
        retentionDays: retention,
        paused: [],
      };
      const paused = prev?.paused ?? [];
      if (c.state === "paused") {
        const since = c.since ? new Date(c.since) : (status?.at ?? now);
        paused.push({
          deviceId: device.id,
          deviceLabel: device.label,
          personId: device.personId,
          personName,
          since,
          daysLeft:
            retention === null
              ? null
              : Math.max(0, retention - Math.floor((now.getTime() - since.getTime()) / DAY_MS)),
        });
      }
      groups.set(id, { key, paused });
    }
  }
  return [...groups.values()]
    .map(({ key, paused }) => ({
      ...key,
      paused: paused.sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity)),
    }))
    .sort(
      (a, b) =>
        STATE_RANK[b.state] - STATE_RANK[a.state] ||
        a.toolKind.localeCompare(b.toolKind) ||
        (b.harnessVersion ?? "").localeCompare(a.harnessVersion ?? "", "es", { numeric: true }),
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
  const checks = failedChecks(status?.doctor ?? null);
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
  /** Retención local de cada harness en días; nula si no borra (configuración del servidor). */
  retentionDays: (toolKind: string) => number | null;
  /** Herramientas que no se pueden releer (Copilot en VS Code trunca su fichero, D104). */
  notRereadable: ReadonlySet<string>;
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
      const inUse = new Set(
        team.flatMap((t) => (t.status?.collectors ?? []).map((c) => c.toolKind)),
      );
      return {
        versions: versionsOf(team, now, deps.retentionDays),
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
        rereadable: [...new Set([...deps.knownTools, ...inUse])]
          .filter((t) => !deps.notRereadable.has(t))
          .sort(),
        minCliVersion: deps.minCliVersion,
      };
    },

    async requestResync(by, spec) {
      if (deps.notRereadable.has(spec.toolKind)) return err("not_rereadable");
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
