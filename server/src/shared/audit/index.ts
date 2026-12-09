import type { Id } from "../kernel/index.ts";

/** Una acción auditada. `action` usa la forma `<módulo>.<verbo>` (p. ej. `periods.close`). */
export interface AuditEntry {
  readonly actorPersonId: Id<"Person"> | null;
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly payload?: Readonly<Record<string, unknown>>;
}

/** Puerto `audit.record` (D116): solo añade, nunca modifica ni borra. */
export interface AuditRecorder {
  record(entry: AuditEntry): Promise<void>;
}
