import { eq, sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import type { NewPerson, PersonRepository } from "../../application/ports.ts";
import type { Person, PersonId } from "../../domain/person.ts";
import { persons } from "./schema.ts";

type Row = typeof persons.$inferSelect;

const toPerson = (row: Row): Person => ({
  id: row.id as PersonId,
  subject: row.keycloakSub,
  email: row.email,
  name: row.name,
  createdAt: row.createdAt,
  deactivatedAt: row.deactivatedAt,
  onboardingIntroAt: row.onboardingIntroAt,
  onboardingDismissedAt: row.onboardingDismissedAt,
});

const one = (rows: Row[]): Person => {
  const row = rows[0];
  if (!row) throw new Error("La persona no existe");
  return toPerson(row);
};

export const postgresPersonRepository = (db: Database): PersonRepository => ({
  async findBySubject(subject) {
    const rows = await db.select().from(persons).where(eq(persons.keycloakSub, subject)).limit(1);
    return rows[0] ? toPerson(rows[0]) : null;
  },
  async exists(id) {
    const rows = await db
      .select({ id: persons.id })
      .from(persons)
      .where(eq(persons.id, id))
      .limit(1);
    return rows.length > 0;
  },
  async upsert(person: NewPerson) {
    const rows = await db
      .insert(persons)
      .values({
        id: person.id,
        keycloakSub: person.subject,
        email: person.email,
        name: person.name,
        createdAt: person.createdAt,
      })
      .onConflictDoUpdate({
        target: persons.keycloakSub,
        set: { email: person.email, name: person.name },
      })
      .returning();
    return one(rows);
  },
  async updateProfile(id: PersonId, profile) {
    return one(await db.update(persons).set(profile).where(eq(persons.id, id)).returning());
  },
  async markOnboarding(id, marks) {
    // Se guarda la primera vez: repetir no cambia la fecha.
    const set = {
      ...(marks.intro && {
        onboardingIntroAt: sql`coalesce(${persons.onboardingIntroAt}, ${marks.at})`,
      }),
      ...(marks.dismissed && {
        onboardingDismissedAt: sql`coalesce(${persons.onboardingDismissedAt}, ${marks.at})`,
      }),
    };
    if (Object.keys(set).length === 0) {
      const rows = await db.select().from(persons).where(eq(persons.id, id)).limit(1);
      return one(rows);
    }
    return one(await db.update(persons).set(set).where(eq(persons.id, id)).returning());
  },
});
