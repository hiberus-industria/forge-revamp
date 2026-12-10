import type { Database } from "../db/client.ts";
import type { Clock } from "../kernel/index.ts";
import { newId } from "../kernel/index.ts";
import type { AuditEntry, AuditRecorder } from "./index.ts";
import { auditLog } from "./schema.ts";

export const postgresAuditRecorder = (db: Database, clock: Clock): AuditRecorder => {
  const recordAll = async (entries: readonly AuditEntry[]): Promise<void> => {
    if (!entries.length) return;
    const at = clock.now();
    await db.insert(auditLog).values(
      entries.map((entry) => ({
        id: newId<"AuditEntry">(),
        at,
        actorPersonId: entry.actorPersonId,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        payload: entry.payload ?? {},
      })),
    );
  };
  return { record: (entry) => recordAll([entry]), recordAll };
};
