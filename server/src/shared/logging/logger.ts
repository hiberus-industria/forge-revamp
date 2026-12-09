import { type Logger, pino } from "pino";

export type { Logger };

/** Logs JSON a stdout (pino). Cada proceso indica su `service`; cada petición añade `requestId`. */
export const createLogger = (service: "forge-api" | "forge-worker", level = "info"): Logger =>
  pino({ level, base: { service }, timestamp: pino.stdTimeFunctions.isoTime });
