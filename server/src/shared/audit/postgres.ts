import type { Database } from "../db/client.ts";
import type { Clock } from "../kernel/index.ts";
import { newId } from "../kernel/index.ts";
import type { AuditEntry, AuditRecorder } from "./index.ts";
import { auditLog } from "./schema.ts";

export const postgresAuditRecorder = (db: Database, clock: Clock): AuditRecorder => ({
  async record(entry: AuditEntry) {
    await db.insert(auditLog).values({
      id: newId<"AuditEntry">(),
      at: clock.now(),
      actorPersonId: entry.actorPersonId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      payload: entry.payload ?? {},
    });
  },
});
