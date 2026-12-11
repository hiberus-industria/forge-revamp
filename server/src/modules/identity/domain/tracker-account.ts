import { err, ok, type Result } from "../../../shared/kernel/index.ts";
import type { Person } from "./person.ts";

/**
 * Cuenta de la persona en el gestor de tareas, tal como la devuelve con su clave personal (D18).
 * El dominio no sabe qué gestor es: lo traduce la ACL.
 */
export interface TrackerAccount {
  readonly userId: number;
  readonly login: string;
  /** Vacío si el gestor no lo publica para esa cuenta. */
  readonly email: string;
}

export type TrackerKeyRejection =
  /** El gestor no publica el email de la cuenta (Redmine: «Ocultar mi dirección de correo», 422). */
  | { readonly kind: "email_hidden" }
  /** D120: la cuenta de la clave no es la de la persona (422). */
  | { readonly kind: "email_mismatch"; readonly accountEmail: string }
  /** D120: cambia a otra cuenta y ya hay horas enviadas con la anterior (409). */
  | { readonly kind: "account_changed" }
  /** La cuenta ya es de otra persona de Forge (409). */
  | { readonly kind: "account_taken" };

/**
 * Reglas para guardar la clave personal del gestor de tareas (D120): el email de la cuenta coincide
 * con el de la persona sin distinguir mayúsculas; renovar la clave de la misma cuenta siempre vale;
 * cambiar a otra cuenta, solo si no hay horas enviadas con la anterior.
 */
export const checkTrackerAccount = (input: {
  person: Person;
  account: TrackerAccount;
  /** La cuenta que ya tiene la persona, si tiene. */
  currentUserId: number | null;
  /** La persona de Forge que ya tiene esa cuenta, si es otra. */
  takenBy: Person["id"] | null;
  hasSentEntries: boolean;
}): Result<void, TrackerKeyRejection> => {
  const { person, account } = input;
  if (account.email.trim() === "") return err({ kind: "email_hidden" });
  if (account.email.trim().toLowerCase() !== person.email.trim().toLowerCase()) {
    return err({ kind: "email_mismatch", accountEmail: account.email });
  }
  if (input.takenBy !== null && input.takenBy !== person.id) return err({ kind: "account_taken" });
  if (
    input.currentUserId !== null &&
    input.currentUserId !== account.userId &&
    input.hasSentEntries
  ) {
    return err({ kind: "account_changed" });
  }
  return ok(undefined);
};

/** Últimos 4 caracteres de la clave, lo único que se vuelve a mostrar (Ajustes › Cuenta). */
export const last4 = (secret: string): string => secret.slice(-4);
