// API pública del módulo usage: lo único que pueden importar otros módulos y main/.
import type { AuditRecorder } from "../../shared/audit/index.ts";
import type { Database } from "../../shared/db/client.ts";
import { fixedWindowLimiter } from "../../shared/http/rate-limit.ts";
import type { Clock } from "../../shared/kernel/index.ts";
import { ingestRoutes } from "./adapters/in/http.ts";
import {
  postgresChannelRepository,
  postgresUsageRepository,
} from "./adapters/out/postgres-usage-repository.ts";
import { type Ingest, ingest } from "./application/ingest.ts";
import type { DeviceOwnership } from "./application/ports.ts";
import { type SubscriptionId, subscriptionFor } from "./domain/channel.ts";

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
}): UsageModule => {
  const channels = postgresChannelRepository(deps.db);
  const usage = postgresUsageRepository(deps.db);
  const run = ingest({
    usage,
    devices: deps.devices,
    audit: deps.audit,
    clock: deps.clock,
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

/** Lo que el worker necesita del uso sin montar la ingesta: el consumo más antiguo. */
export const createUsageHistory = (db: Database): { oldestOccurredAt(): Promise<Date | null> } => {
  const usage = postgresUsageRepository(db);
  return { oldestOccurredAt: () => usage.oldestOccurredAt() };
};
