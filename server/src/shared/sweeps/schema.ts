import { integer, text, timestamp } from "drizzle-orm/pg-core";
import { sharedSchema } from "../db/schemas.ts";

/** Última pasada de cada job periódico; cada job escribe solo su fila (D102, D105, D116). */
export const sweepRuns = sharedSchema.table("sweep_runs", {
  job: text("job").primaryKey(),
  lastStartedAt: timestamp("last_started_at", { withTimezone: true }).notNull(),
  lastFinishedAt: timestamp("last_finished_at", { withTimezone: true }),
  lastSucceededAt: timestamp("last_succeeded_at", { withTimezone: true }),
  processed: integer("processed").notNull().default(0),
  error: text("error"),
  /** valuation.value: huella de channel_mappings aplicada (D117). */
  configHash: text("config_hash"),
});
