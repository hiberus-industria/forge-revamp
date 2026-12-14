import { addDays, type Day, type Id } from "../../../shared/kernel/index.ts";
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
  /** Último día con horas de alguien con clave en Forge (D148); nulo si no se le conocen. */
  readonly lastHoursOn: Day | null;
  /** Cerrado en el gestor de tareas: no admite horas nuevas (D149). */
  readonly closed: boolean;
  /** Tiene subproyectos: agrupa proyectos y no tiene trabajo propio (D149). */
  readonly hasChildren: boolean;
}

/**
 * Se ofrece como candidato (D149): ni agrupa subproyectos ni está cerrado. Los ya dados de alta se
 * listan siempre, aunque se cierren después.
 */
export const isOffered = (p: ExternalProject): boolean =>
  p.projectId !== null || (!p.hasChildren && !p.closed);

/** Días hacia atrás que cuentan como «horas recientes» (D148). */
export const RECENT_HOURS_DAYS = 60;

/** Primer día de la ventana de horas recientes que acaba en `today` (D148). */
export const recentHoursFrom = (today: Day): Day => addDays(today, -(RECENT_HOURS_DAYS - 1));

/** Alguien con clave en Forge imputó horas al proyecto en la ventana reciente (D148). */
export const hasRecentHours = (p: ExternalProject, today: Day): boolean =>
  p.lastHoursOn !== null && p.lastHoursOn >= recentHoursFrom(today);

/**
 * Candidato por decidir (contador de Catálogo y «Por decidir», D147, D148): sin dar de alta, sin
 * descartar y con horas recientes. Los demás se listan aparte y no cuentan.
 */
export const isUndecided = (p: ExternalProject, today: Day): boolean =>
  isOffered(p) && p.projectId === null && p.dismissedAt === null && hasRecentHours(p, today);
