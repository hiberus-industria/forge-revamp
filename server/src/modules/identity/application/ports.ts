import type { Result } from "../../../shared/kernel/index.ts";
import type { Person, PersonId, VerifiedIdentity } from "../domain/person.ts";

/** Verifica un token de acceso y devuelve la identidad. Lo implementa la ACL del proveedor. */
export interface IdentityProvider {
  verify(token: string): Promise<Result<VerifiedIdentity, "invalid_token">>;
}

export interface NewPerson {
  readonly id: PersonId;
  readonly subject: string;
  readonly email: string;
  readonly name: string;
  readonly createdAt: Date;
}

export interface PersonRepository {
  findBySubject(subject: string): Promise<Person | null>;
  /** Alta idempotente por `subject`: si ya existe (dos primeras peticiones a la vez), actualiza el perfil. */
  upsert(person: NewPerson): Promise<Person>;
  updateProfile(id: PersonId, profile: { email: string; name: string }): Promise<Person>;
}
