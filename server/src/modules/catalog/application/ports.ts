import type { AsyncResult, Day, Id } from "../../../shared/kernel/index.ts";
import type {
  ChargeCode,
  ChargeCodeError,
  ChargeCodeId,
  TaskLookup,
  UpstreamTask,
} from "../domain/charge-code.ts";
import type { Client, ClientId } from "../domain/client.ts";
import type { ExternalProject, Project, ProjectId } from "../domain/project.ts";

type PersonId = Id<"Person">;

// ── Gestor de tareas (ACL `integrations/redmine`) ─────────────────────────────────────────────

/** Un proyecto que la clave puede ver. */
export interface TrackerProject {
  readonly externalId: string;
  readonly name: string;
  readonly identifier: string;
  /** Proyecto padre en el gestor de tareas, si lo tiene. */
  readonly parentExternalId: string | null;
  /** No admite horas nuevas (D149). */
  readonly closed: boolean;
}

export interface TrackerTimeEntry {
  readonly externalId: string;
  readonly projectExternalId: string;
  readonly taskExternalId: string | null;
  readonly externalUser: string;
  readonly day: Day;
  /** Decimal en texto. */
  readonly hours: string;
}

export type TrackerError =
  /** 401: la clave ya no vale (se marca inválida y se prueba la siguiente). */
  | { readonly kind: "unauthorized" }
  /** 403/404 del recurso: esta clave no lo ve (se prueba la siguiente). */
  | { readonly kind: "forbidden" }
  /** Sin respuesta útil (red, 5xx, formato): la pasada falla y pg-boss la reintenta. */
  | { readonly kind: "unavailable"; readonly reason: string };

/**
 * Lecturas del gestor de tareas con la clave de una persona. Cada listado se recorre entero: un
 * resultado `ok` es siempre una lectura completa (04 § Paginación).
 */
export interface TrackerSession {
  projects(): AsyncResult<TrackerProject[], TrackerError>;
  /** Usuarios miembros del proyecto (los grupos no). */
  members(projectExternalId: string): AsyncResult<string[], TrackerError>;
  /** Tareas abiertas y cerradas del proyecto, sin subproyectos (D80). */
  tasks(projectExternalId: string): AsyncResult<UpstreamTask[], TrackerError>;
  task(taskExternalId: string): AsyncResult<TaskLookup, TrackerError>;
  timeEntries(
    projectExternalId: string,
    from: Day,
    to: Day,
  ): AsyncResult<TrackerTimeEntry[], TrackerError>;
  /** Horas de la propia persona de la clave en todos los proyectos que ve (D148). */
  ownTimeEntries(from: Day, to: Day): AsyncResult<TrackerTimeEntry[], TrackerError>;
}

export interface WorkTracker {
  session(secret: string): TrackerSession;
}

/** Claves personales con las que leer (módulo identity). */
export interface TrackerKeySource {
  usable(): Promise<{ personId: PersonId; secret: string }[]>;
  markInvalid(personId: PersonId): Promise<void>;
  /** Persona de Forge de cada usuario del gestor. */
  personsByTrackerUser(): Promise<ReadonlyMap<string, PersonId>>;
}

// ── Persistencia ──────────────────────────────────────────────────────────────────────────────

export interface ClientSummary {
  readonly client: Client;
  readonly activeProjects: number;
}

export interface ProjectSummary {
  readonly project: Project;
  readonly openChargeCodes: number;
  readonly members: number;
  /** Cerrado en el gestor de tareas (D149); `false` si no se conoce. */
  readonly closedUpstream: boolean;
}

export interface ChargeCodeChange {
  readonly before: ChargeCode | null;
  readonly after: ChargeCode;
}

export interface CatalogRepository {
  // Clientes
  listClients(): Promise<ClientSummary[]>;
  getClient(id: ClientId): Promise<Client | null>;
  /** `false` si el nombre ya existe (sin distinguir mayúsculas). */
  insertClient(client: Client): Promise<boolean>;
  /** `false` si el nombre ya existe. */
  renameClient(id: ClientId, name: string): Promise<boolean>;
  setClientArchived(id: ClientId, at: Date | null): Promise<void>;
  activeProjectsOf(id: ClientId): Promise<number>;

  // Proyectos y candidatos
  listProjects(): Promise<ProjectSummary[]>;
  getProject(id: ProjectId): Promise<Project | null>;
  /** Alta de un candidato; `false` si ese proyecto externo ya está dado de alta. */
  insertProject(project: Project & { externalId: string }): Promise<boolean>;
  updateProject(
    id: ProjectId,
    change: { clientId?: ClientId; archivedAt?: Date | null },
  ): Promise<void>;
  /** Proyectos de Forge enlazados a un proyecto externo, por id externo (archivados incluidos). */
  linkedProjects(): Promise<Project[]>;
  listExternalProjects(): Promise<ExternalProject[]>;
  getExternalProject(externalId: string): Promise<ExternalProject | null>;
  setExternalProjectDismissed(externalId: string, at: Date | null): Promise<void>;
  /** Candidatos por decidir a `today`: ni dados de alta ni descartados, con horas recientes (D148). */
  countUndecided(today: Day): Promise<number>;

  // Sincronización
  upsertExternalProjects(
    projects: readonly (TrackerProject & { readonly hasChildren: boolean })[],
    at: Date,
  ): Promise<void>;
  /** Quita los proyectos externos no vistos desde `before` que no están dados de alta. */
  pruneExternalProjects(before: Date): Promise<number>;
  /** Adelanta el último día con horas de cada proyecto externo (nunca lo atrasa, D148). */
  recordRecentHours(lastByProject: ReadonlyMap<string, Day>): Promise<void>;
  memberUsersOf(projectId: ProjectId): Promise<string[]>;
  replaceMembers(
    projectId: ProjectId,
    members: readonly { externalUser: string; personId: PersonId | null }[],
    at: Date,
  ): Promise<void>;
  /** Las partidas vivas del proyecto. */
  liveChargeCodesOf(projectId: ProjectId): Promise<ChargeCode[]>;
  /**
   * Inserta o actualiza (por id externo) la partida de cada tarea en `projectId`, viva; devuelve
   * cada partida antes y después.
   */
  upsertChargeCodes(
    projectId: ProjectId,
    tasks: readonly UpstreamTask[],
    at: Date,
  ): Promise<ChargeCodeChange[]>;
  markChargeCodeDeleted(id: ChargeCodeId, at: Date): Promise<ChargeCode>;
  /**
   * Fija el error de los work items de la partida (D119) sin pisar uno de otro origen
   * (`conflict`); devuelve los work items que cambian.
   */
  setWorkItemError(
    chargeCodeId: ChargeCodeId,
    error: Exclude<ChargeCodeError, "conflict"> | null,
  ): Promise<number>;
  /** Upsert por id externo; las del rango del proyecto que no llegan se marcan borradas. */
  syncTimeEntries(
    projectId: ProjectId,
    entries: readonly (TrackerTimeEntry & { personId: PersonId | null })[],
    range: { from: Day; to: Day },
    at: Date,
  ): Promise<{ written: number; deleted: number }>;
}
