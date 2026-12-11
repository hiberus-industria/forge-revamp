import type { Id } from "../../../shared/kernel/index.ts";
import type { ProjectId } from "./project.ts";

export type ChargeCodeId = Id<"ChargeCode">;

export type ChargeCodeStatus = "open" | "closed";

/** Partida: saco de imputación de un proyecto (tarea del gestor de tareas, D46, D85). */
export interface ChargeCode {
  readonly id: ChargeCodeId;
  readonly projectId: ProjectId;
  readonly externalId: string;
  readonly name: string;
  readonly status: ChargeCodeStatus;
  readonly assigneeExternalUser: string | null;
  /** Horas estimadas en el gestor (D90), decimal en texto. */
  readonly estimatedHours: string | null;
  readonly deletedAt: Date | null;
}

/** Una tarea tal como la publica el gestor de tareas (ya traducida por la ACL). */
export interface UpstreamTask {
  readonly externalId: string;
  readonly projectExternalId: string;
  readonly name: string;
  readonly closed: boolean;
  readonly assigneeExternalUser: string | null;
  readonly estimatedHours: string | null;
}

/** Motivo por el que la tarea de un work item no vale (D67, D119). */
export type ChargeCodeError = "not_found" | "closed" | "unknown_project" | "conflict";

/**
 * Qué pasó con una tarea conocida que ya no aparece en el listado completo de su proyecto (D119),
 * según la consulta de esa tarea:
 * - no existe → borrada;
 * - está en otro proyecto del catálogo → movida;
 * - está en un proyecto fuera del catálogo, o no se puede ver → como borrada, `unknown_project`.
 */
export type MissingTaskFate =
  | { readonly kind: "deleted"; readonly error: "not_found" | "unknown_project" }
  | { readonly kind: "moved"; readonly projectId: ProjectId; readonly task: UpstreamTask };

export type TaskLookup =
  | { readonly kind: "found"; readonly task: UpstreamTask }
  | { readonly kind: "gone" }
  | { readonly kind: "hidden" };

export const fateOfMissing = (
  lookup: TaskLookup,
  catalogProjects: ReadonlyMap<string, ProjectId>,
): MissingTaskFate => {
  if (lookup.kind === "gone") return { kind: "deleted", error: "not_found" };
  if (lookup.kind === "hidden") return { kind: "deleted", error: "unknown_project" };
  const projectId = catalogProjects.get(lookup.task.projectExternalId);
  return projectId
    ? { kind: "moved", projectId, task: lookup.task }
    : { kind: "deleted", error: "unknown_project" };
};

/** Estado de la partida que sale de la tarea del gestor. */
export const statusOf = (task: UpstreamTask): ChargeCodeStatus => (task.closed ? "closed" : "open");

/**
 * Error que deben llevar los work items de una partida tras sincronizarla (D119): borrada o fuera
 * del catálogo → su motivo; cerrada → `closed`; abierta y viva → ninguno.
 */
export const workItemErrorAfterSync = (
  status: ChargeCodeStatus,
  deleted: false | "not_found" | "unknown_project",
): Exclude<ChargeCodeError, "conflict"> | null => {
  if (deleted) return deleted;
  return status === "closed" ? "closed" : null;
};

/**
 * Si un cambio en la partida afecta a la imputación (se recalculan sus usos, D119): cambia de
 * proyecto, se cierra o se reabre, o se borra o reaparece. El nombre o las horas estimadas, no.
 */
export const affectsAttribution = (
  before: Pick<ChargeCode, "projectId" | "status" | "deletedAt"> | null,
  after: Pick<ChargeCode, "projectId" | "status" | "deletedAt">,
): boolean =>
  before !== null &&
  (before.projectId !== after.projectId ||
    before.status !== after.status ||
    (before.deletedAt === null) !== (after.deletedAt === null));
