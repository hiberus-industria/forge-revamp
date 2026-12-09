import type { InvalidConfig } from "../shared/config/env.ts";
import type { SchemaNotReady, UnsupportedPostgres } from "../shared/db/client.ts";
import type { AsyncResult } from "../shared/kernel/index.ts";
import { createLogger, type ServiceName } from "../shared/logging/logger.ts";

/** Fallos esperados del arranque (D128): el proceso sale con código 1 y un log claro, sin traza. */
export type StartupError = InvalidConfig | UnsupportedPostgres | SchemaNotReady;

export type Stop = () => Promise<void>;

export const describeStartupError = (error: StartupError): string => {
  switch (error.kind) {
    case "invalid_config":
      return `Configuración no válida: ${error.issues.join("; ")}`;
    case "unsupported_postgres":
      return `Forge necesita Postgres ≥ 15 y el servidor es ${error.version}`;
    case "schema_not_ready":
      return `El esquema tiene ${error.applied} de ${error.expected} migraciones tras esperar ${error.waitedMs} ms`;
  }
};

/** Arranca un servicio y lo para con SIGTERM/SIGINT. Lo usan los entrypoints `api.ts` y `worker.ts`. */
export const runService = async (
  service: ServiceName,
  start: () => AsyncResult<Stop, StartupError>,
): Promise<void> => {
  const started = await start();
  if (!started.ok) {
    createLogger(service).fatal({ error: started.error }, describeStartupError(started.error));
    process.exitCode = 1;
    return;
  }
  const stop = started.value;
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void stop());
};
