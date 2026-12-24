// API pública del módulo usage: lo único que pueden importar otros módulos y main/.
import type { AuditRecorder } from "../../shared/audit/index.ts";
import type { Database } from "../../shared/db/client.ts";
import { fixedWindowLimiter } from "../../shared/http/rate-limit.ts";
import type { Clock } from "../../shared/kernel/index.ts";
import { ingestRoutes } from "./adapters/in/http.ts";
import {
  channelsFingerprint,
  postgresChannelRepository,
  postgresUsageReads,
  postgresUsageRepository,
} from "./adapters/out/postgres-usage-repository.ts";
import type { UsageReads } from "./application/changes.ts";
import { type Ingest, ingest } from "./application/ingest.ts";
import type { DeviceOwnership } from "./application/ports.ts";
import { type SubscriptionId, subscriptionFor } from "./domain/channel.ts";

export type {
  ChangeCursor,
  ChangedUsage,
  UsageOnBranch,
  UsageReads,
  UsageRecord,
} from "./application/changes.ts";
export type { DeviceOwnership } from "./application/ports.ts";
export type { SubscriptionId } from "./domain/channel.ts";

export interface UsageModule {
  readonly ingest: Ingest;
  /** Suscripción de un canal `(herramienta, proveedor)` (D58, D117); `null` si Hiberus no lo paga. */
  subscriptionFor(toolKind: string, providerRaw: string): Promise<SubscriptionId | null>;
  /** Instante del consumo más antiguo (carga inicial de precios y tipos de cambio, 04). */
  oldestOccurredAt(): Promise<Date | null>;
  /** Rutas `/v1/ingest/*`; se montan tras `requirePerson`. */
  readonly routes: ReturnType<typeof ingestRoutes>;
}

export const createUsageModule = (deps: {
  db: Database;
  devices: DeviceOwnership;
  audit: AuditRecorder;
  clock: Clock;
  /** Fecha de lanzamiento (`FORGE_LAUNCH_DATE`): la ingesta rechaza lo anterior (D214). */
  launch: Date | null;
  /** Hay consumos nuevos o corregidos: despierta los barridos (deduplicado por quien escucha). */
  changed?: () => void;
}): UsageModule => {
  const channels = postgresChannelRepository(deps.db);
  const usage = postgresUsageRepository(deps.db);
  const run = ingest({
    usage,
    devices: deps.devices,
    audit: deps.audit,
    clock: deps.clock,
    launch: deps.launch,
    changed: deps.changed ?? (() => {}),
  });
  return {
    ingest: run,
    async subscriptionFor(toolKind, providerRaw) {
      return subscriptionFor(await channels.all(), toolKind, providerRaw);
    },
    oldestOccurredAt: () => usage.oldestOccurredAt(),
    routes: ingestRoutes({
      ingest: run,
      channels,
      // 60 lotes por minuto y dispositivo (10 § Seguridad).
      limiter: fixedWindowLimiter({ limit: 60, windowMs: 60_000, clock: deps.clock }),
    }),
  };
};

/**
 * Lo que el worker necesita del uso sin montar la ingesta: el consumo más antiguo (pricing), la
 * lista de cambios y las lecturas que usan los barridos (D143), y los canales (D117).
 */
export interface UsageHistory extends UsageReads {
  oldestOccurredAt(): Promise<Date | null>;
  subscriptionFor(toolKind: string, providerRaw: string): Promise<SubscriptionId | null>;
  /** Huella de `channel_mappings`: si cambia, se revaloran los meses abiertos (D117). */
  channelsFingerprint(): Promise<string>;
}

export const createUsageHistory = (db: Database): UsageHistory => {
  const usage = postgresUsageRepository(db);
  const channels = postgresChannelRepository(db);
  return {
    ...postgresUsageReads(db),
    oldestOccurredAt: () => usage.oldestOccurredAt(),
    async subscriptionFor(toolKind, providerRaw) {
      return subscriptionFor(await channels.all(), toolKind, providerRaw);
    },
    channelsFingerprint: async () => channelsFingerprint(await channels.all()),
  };
};
