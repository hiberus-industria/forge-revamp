import { sql } from "drizzle-orm";
import { char, check, integer, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { periodsSchema } from "../../../../shared/db/schemas.ts";

const tz = { withTimezone: true } as const;

/**
 * Estado de cada mes (D115). Un mes sin fila está abierto; la escribe solo este módulo
 * (`markClosed`/`reopen`, que llegan con el cierre en P3.3). `closed_by`/`reopened_by` son personas
 * de identity (sin FK entre módulos).
 */
export const periods = periodsSchema.table(
  "periods",
  {
    period: char("period", { length: 7 }).primaryKey(),
    status: text("status").notNull(),
    closedAt: timestamp("closed_at", tz),
    closedBy: uuid("closed_by"),
    snapshotVersion: integer("snapshot_version").notNull().default(0),
    reopenedAt: timestamp("reopened_at", tz),
    reopenedBy: uuid("reopened_by"),
    reopenReason: text("reopen_reason"),
  },
  (t) => [check("periods_status_check", sql`${t.status} IN ('open', 'closed')`)],
);
