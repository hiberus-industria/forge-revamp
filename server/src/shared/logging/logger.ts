import { type Logger, pino } from "pino";

export type { Logger };

export type ServiceName = "forge-api" | "forge-worker";

/**
 * Logs JSON a stdout (pino). Con OpenTelemetry activo (D130), `instrumentation-pino` añade
 * `trace_id`/`span_id` a cada línea y envía el registro por OTLP: el log de una petición o de un job
 * se enlaza con su traza. Cada proceso indica su `service`; cada petición añade `requestId`.
 */
export const createLogger = (service: ServiceName, level = "info"): Logger =>
  pino({ level, base: { service }, timestamp: pino.stdTimeFunctions.isoTime });
