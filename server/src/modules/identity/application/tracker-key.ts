import type { AuditRecorder } from "../../../shared/audit/index.ts";
import { type AsyncResult, type Clock, err, ok } from "../../../shared/kernel/index.ts";
import type { Person, PersonId } from "../domain/person.ts";
import { checkTrackerAccount, last4, type TrackerKeyRejection } from "../domain/tracker-account.ts";
import type {
  HasSentEntries,
  StoredTrackerKey,
  TrackerAccounts,
  TrackerKeyRepository,
} from "./ports.ts";

interface Deps {
  readonly repository: TrackerKeyRepository;
  readonly accounts: TrackerAccounts;
  readonly hasSentEntries: HasSentEntries;
  /** Último envío de horas de la persona (`GET /me/credentials/redmine`). */
  readonly lastExportAt: (personId: PersonId) => Promise<Date | null>;
  readonly audit: AuditRecorder;
  readonly clock: Clock;
  /** Tras guardar una clave (se encola la sincronización del catálogo, que ve otros proyectos). */
  readonly onSaved: (personId: PersonId) => void;
}

export type SaveTrackerKeyError =
  | TrackerKeyRejection
  | { readonly kind: "invalid_key" }
  | { readonly kind: "unavailable"; readonly reason: string };

export interface TrackerKeys {
  get(personId: PersonId): Promise<StoredTrackerKey | null>;
  lastExportAt(personId: PersonId): Promise<Date | null>;
  /** `PUT /v1/me/credentials/redmine` (D18, D116, D120). */
  save(person: Person, secret: string): AsyncResult<StoredTrackerKey, SaveTrackerKeyError>;
  /** `DELETE /v1/me/credentials/redmine`: `false` si no había clave. */
  remove(personId: PersonId): Promise<boolean>;
}

const AUDIT_ENTITY = "tracker_key";

export const trackerKeys = (deps: Deps): TrackerKeys => ({
  get: (personId) => deps.repository.find(personId),
  lastExportAt: (personId) => deps.lastExportAt(personId),
  async save(person, secret) {
    const account = await deps.accounts.whoAmI(secret);
    if (!account.ok) return account;
    const accepted = checkTrackerAccount({
      person,
      account: account.value,
      currentUserId: await deps.repository.trackerUserOf(person.id),
      takenBy: await deps.repository.personWithTrackerUser(account.value.userId),
      hasSentEntries: await deps.hasSentEntries(person.id),
    });
    if (!accepted.ok) return accepted;
    const at = deps.clock.now();
    await deps.repository.save({
      personId: person.id,
      secret,
      login: account.value.login,
      last4: last4(secret),
      trackerUserId: account.value.userId,
      at,
    });
    // Sin el secreto (10 § Auditoría).
    await deps.audit.record({
      actorPersonId: person.id,
      action: "identity.save_tracker_key",
      entityType: AUDIT_ENTITY,
      entityId: person.id,
      payload: { login: account.value.login, trackerUserId: account.value.userId },
    });
    deps.onSaved(person.id);
    const stored = await deps.repository.find(person.id);
    return stored ? ok(stored) : err({ kind: "unavailable", reason: "la clave no se guardó" });
  },
  async remove(personId) {
    const removed = await deps.repository.delete(personId);
    if (removed) {
      await deps.audit.record({
        actorPersonId: personId,
        action: "identity.remove_tracker_key",
        entityType: AUDIT_ENTITY,
        entityId: personId,
      });
    }
    return removed;
  },
});
