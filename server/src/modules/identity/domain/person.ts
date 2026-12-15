import type { Id } from "../../../shared/kernel/index.ts";

export type PersonId = Id<"Person">;

/** Permisos de Forge: solo vienen del proveedor de identidad (D63, D83). */
export type Role = "user" | "manager";

export interface Person {
  readonly id: PersonId;
  /** Identificador estable de la persona en el proveedor de identidad. */
  readonly subject: string;
  readonly email: string;
  readonly name: string;
  readonly createdAt: Date;
  readonly deactivatedAt: Date | null;
  /** Primeros pasos (D169): leyó «Antes de empezar». */
  readonly onboardingIntroAt: Date | null;
  /** Primeros pasos (D169): pulsó «Terminar más tarde». */
  readonly onboardingDismissedAt: Date | null;
}

/** Lo que el proveedor de identidad garantiza de quien llama, ya verificado. */
export interface VerifiedIdentity {
  readonly subject: string;
  readonly email: string;
  readonly name: string;
  readonly roles: readonly Role[];
}

/** Sin ningún rol de Forge no hay acceso, aunque el token sea válido. */
export const canUseForge = (identity: VerifiedIdentity): boolean => identity.roles.length > 0;

/** El email y el nombre los manda el proveedor: se copian cuando cambian. */
export const profileChanged = (person: Person, identity: VerifiedIdentity): boolean =>
  person.email !== identity.email || person.name !== identity.name;
