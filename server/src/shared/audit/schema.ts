import { index, jsonb, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { sharedSchema } from "../db/schemas.ts";

/** Registro de solo añadir; lo escriben todos los módulos con `audit.record` (D116, D124). */
export const auditLog = sharedSchema.table(
  "audit_log",
  {
    id: uuid("id").primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    /** Nulo cuando actúa el sistema (jobs). */
    actorPersonId: uuid("actor_person_id"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    payload: jsonb("payload").notNull().default({}),
  },
  (t) => [
    index("audit_log_entity_idx").on(t.entityType, t.entityId, t.at),
    index("audit_log_at_idx").on(t.at),
  ],
);
