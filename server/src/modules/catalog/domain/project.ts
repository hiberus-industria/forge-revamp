import type { Id } from "../../../shared/kernel/index.ts";
import type { ClientId } from "./client.ts";

export type ProjectId = Id<"Project">;

/** Proyecto de un cliente (o interno). Siempre pertenece a un cliente (invariante 2). */
export interface Project {
  readonly id: ProjectId;
  readonly clientId: ClientId;
  readonly name: string;
  /** Id del proyecto en el gestor de tareas (`ExternalRef`, opaco para el dominio). */
  readonly externalId: string | null;
  readonly archivedAt: Date | null;
}

/**
 * Proyecto del gestor de tareas que alguien con clave puede ver (D23): es candidato hasta que un
 * manager le da cliente (alta) o lo descarta (D147).
 */
export interface ExternalProject {
  readonly externalId: string;
  readonly name: string;
  readonly identifier: string;
  readonly lastSeenAt: Date;
  readonly dismissedAt: Date | null;
  /** El proyecto de Forge que lo enlaza, si ya está dado de alta. */
  readonly projectId: ProjectId | null;
}
