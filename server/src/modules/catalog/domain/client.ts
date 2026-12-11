import { err, type Id, ok, type Result } from "../../../shared/kernel/index.ts";

export type ClientId = Id<"Client">;

/** Destinatario final del gasto. Solo se crea en Forge (D86). */
export interface Client {
  readonly id: ClientId;
  readonly name: string;
  /** El cliente interno «Hiberus Industria 5.0» (D78): viene de seed y no se archiva. */
  readonly internal: boolean;
  readonly archivedAt: Date | null;
}

export const CLIENT_NAME_MAX = 120;

export type ClientNameError = { readonly kind: "invalid_name" };

/** Nombre limpio: sin espacios sobrantes, no vacío y hasta 120 caracteres. */
export const clientName = (raw: string): Result<string, ClientNameError> => {
  const name = raw.trim().replace(/\s+/g, " ");
  return name.length === 0 || name.length > CLIENT_NAME_MAX
    ? err({ kind: "invalid_name" })
    : ok(name);
};

/** Clave para el nombre único (sin distinguir mayúsculas). */
export const nameKey = (name: string): string => name.toLocaleLowerCase("es");

export type ArchiveClientError =
  | { readonly kind: "internal_client" }
  | { readonly kind: "has_projects"; readonly projects: number };

/**
 * D86: solo se archiva un cliente sin proyectos (cuentan los no archivados), y nunca el interno.
 */
export const canArchive = (
  client: Client,
  activeProjects: number,
): Result<void, ArchiveClientError> => {
  if (client.internal) return err({ kind: "internal_client" });
  if (activeProjects > 0) return err({ kind: "has_projects", projects: activeProjects });
  return ok(undefined);
};

/** Un cliente archivado no se puede elegir para un proyecto (D86). */
export const canReceiveProjects = (client: Client): Result<void, { kind: "client_archived" }> =>
  client.archivedAt === null ? ok(undefined) : err({ kind: "client_archived" });
