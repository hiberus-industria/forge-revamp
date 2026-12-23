import { type Clock, err, newId, ok, type Result } from "../../../shared/kernel/index.ts";
import { canUseForge, type Person, profileChanged, type Role } from "../domain/person.ts";
import type { IdentityProvider, PersonRepository } from "./ports.ts";

export interface CurrentPerson {
  readonly person: Person;
  readonly roles: readonly Role[];
}

export type AuthenticationError =
  | { readonly kind: "unauthenticated" }
  | { readonly kind: "forbidden" }
  /** No se ha podido comprobar el token (D216). */
  | { readonly kind: "provider_unavailable"; readonly reason: string };

export type Authenticate = (
  token: string | null,
) => Promise<Result<CurrentPerson, AuthenticationError>>;

/**
 * Caso de uso de cada petición autenticada: verifica el token y crea la persona en su primer
 * acceso, o copia el email y el nombre si han cambiado en el proveedor.
 */
export const authenticate =
  (deps: {
    identityProvider: IdentityProvider;
    persons: PersonRepository;
    clock: Clock;
  }): Authenticate =>
  async (token) => {
    if (!token) return err({ kind: "unauthenticated" });
    const verified = await deps.identityProvider.verify(token);
    if (!verified.ok) {
      return err(
        verified.error.kind === "provider_unavailable"
          ? verified.error
          : { kind: "unauthenticated" },
      );
    }
    const identity = verified.value;
    if (!canUseForge(identity)) return err({ kind: "forbidden" });

    let person = await deps.persons.findBySubject(identity.subject);
    if (!person) {
      person = await deps.persons.upsert({
        id: newId<"Person">(),
        subject: identity.subject,
        email: identity.email,
        name: identity.name,
        createdAt: deps.clock.now(),
      });
    } else if (profileChanged(person, identity)) {
      person = await deps.persons.updateProfile(person.id, {
        email: identity.email,
        name: identity.name,
      });
    }
    if (person.deactivatedAt) return err({ kind: "forbidden" });
    return ok({ person, roles: identity.roles });
  };
