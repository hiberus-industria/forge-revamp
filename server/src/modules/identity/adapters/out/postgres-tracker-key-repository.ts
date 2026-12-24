import { and, count, eq, isNotNull, isNull, ne } from "drizzle-orm";
import type { KeyRing } from "../../../../shared/crypto/key-ring.ts";
import type { Database } from "../../../../shared/db/client.ts";
import type { TrackerKeyRepository, UsableTrackerKey } from "../../application/ports.ts";
import type { PersonId } from "../../domain/person.ts";
import { credentials, persons } from "./schema.ts";

/** El gestor de tareas de Forge es Redmine (D18): `credentials.system`. */
const SYSTEM = "redmine";

const own = (personId: PersonId) =>
  and(eq(credentials.personId, personId), eq(credentials.system, SYSTEM));

export const postgresTrackerKeyRepository = (
  db: Database,
  ring: KeyRing,
  onUnreadable: (personId: PersonId, reason: string) => void,
): TrackerKeyRepository => ({
  async find(personId) {
    const [row] = await db.select().from(credentials).where(own(personId));
    return row
      ? {
          personId,
          login: row.externalLogin,
          last4: row.last4,
          invalidAt: row.invalidAt,
          updatedAt: row.updatedAt,
        }
      : null;
  },
  async save({ personId, secret, login, last4, trackerUserId, at }) {
    const sealed = ring.seal(secret);
    const values = {
      secretCiphertext: sealed.ciphertext,
      keyVersion: sealed.keyVersion,
      externalLogin: login,
      last4,
      invalidAt: null,
      updatedAt: at,
    };
    await db.transaction(async (tx) => {
      await tx
        .insert(credentials)
        .values({ personId, system: SYSTEM, ...values })
        .onConflictDoUpdate({ target: [credentials.personId, credentials.system], set: values });
      await tx
        .update(persons)
        .set({ redmineUserId: trackerUserId })
        .where(eq(persons.id, personId));
    });
  },
  async delete(personId) {
    const rows = await db
      .delete(credentials)
      .where(own(personId))
      .returning({ id: credentials.personId });
    return rows.length > 0;
  },
  async markInvalid(personId, at) {
    await db
      .update(credentials)
      .set({ invalidAt: at })
      .where(and(own(personId), isNull(credentials.invalidAt)));
  },
  async usable() {
    const rows = await db
      .select({
        personId: credentials.personId,
        ciphertext: credentials.secretCiphertext,
        keyVersion: credentials.keyVersion,
        trackerUserId: persons.redmineUserId,
      })
      .from(credentials)
      .innerJoin(persons, eq(persons.id, credentials.personId))
      .where(
        and(
          eq(credentials.system, SYSTEM),
          isNull(credentials.invalidAt),
          isNull(persons.deactivatedAt),
        ),
      )
      .orderBy(credentials.personId);
    const keys: UsableTrackerKey[] = [];
    for (const row of rows) {
      const personId = row.personId as PersonId;
      const secret = ring.open({ ciphertext: row.ciphertext, keyVersion: row.keyVersion });
      if (!secret.ok) {
        onUnreadable(personId, secret.error.kind);
        continue;
      }
      keys.push({ personId, trackerUserId: row.trackerUserId, secret: secret.value });
    }
    return keys;
  },
  async personsByTrackerUser() {
    const rows = await db
      .select({ id: persons.id, userId: persons.redmineUserId })
      .from(persons)
      .where(isNotNull(persons.redmineUserId));
    return new Map(rows.flatMap((r) => (r.userId === null ? [] : [[r.userId, r.id as PersonId]])));
  },
  async trackerUserOf(personId) {
    const [row] = await db
      .select({ userId: persons.redmineUserId })
      .from(persons)
      .where(eq(persons.id, personId));
    return row?.userId ?? null;
  },
  async personWithTrackerUser(userId) {
    const [row] = await db
      .select({ id: persons.id })
      .from(persons)
      .where(eq(persons.redmineUserId, userId));
    return (row?.id as PersonId | undefined) ?? null;
  },
  async reseal() {
    const rows = await db
      .select({
        personId: credentials.personId,
        ciphertext: credentials.secretCiphertext,
        keyVersion: credentials.keyVersion,
      })
      .from(credentials)
      .where(and(eq(credentials.system, SYSTEM), ne(credentials.keyVersion, ring.active)));
    let resealed = 0;
    let unreadable = 0;
    for (const row of rows) {
      const personId = row.personId as PersonId;
      const secret = ring.open(row);
      if (!secret.ok) {
        onUnreadable(personId, secret.error.kind);
        unreadable += 1;
        continue;
      }
      const sealed = ring.seal(secret.value);
      // Solo si nadie la ha cambiado desde que se leyó: la que guarde ahora la persona manda.
      const written = await db
        .update(credentials)
        .set({ secretCiphertext: sealed.ciphertext, keyVersion: sealed.keyVersion })
        .where(
          and(
            own(personId),
            eq(credentials.keyVersion, row.keyVersion),
            eq(credentials.secretCiphertext, row.ciphertext),
          ),
        )
        .returning({ id: credentials.personId });
      resealed += written.length;
    }
    const versions = await db
      .select({ keyVersion: credentials.keyVersion, rows: count() })
      .from(credentials)
      .where(eq(credentials.system, SYSTEM))
      .groupBy(credentials.keyVersion)
      .orderBy(credentials.keyVersion);
    return {
      resealed,
      unreadable,
      byVersion: Object.fromEntries(versions.map((v) => [v.keyVersion, v.rows])),
    };
  },
});
