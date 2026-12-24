import type { AsyncResult, Day, Id } from "../../../shared/kernel/index.ts";
import type {
  ChangeRequestId,
  ChangeRequestState,
  UpstreamChangeRequest,
  UpstreamCheck,
} from "../domain/change-request.ts";
import type {
  ChargeCode,
  ChargeCodeError,
  ChargeCodeId,
  TaskLookup,
  UpstreamTask,
} from "../domain/charge-code.ts";
import type { Client, ClientId } from "../domain/client.ts";
import type { ExternalProject, Project, ProjectId } from "../domain/project.ts";
import type {
  ChargeCodeLink,
  ChargeCodeResolution,
  IssueLookup,
  RepositoryId,
  StoredLink,
  UpstreamIssue,
  UpstreamRepository,
  WorkItemId,
} from "../domain/work-item.ts";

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

// ── Alojamiento de código (ACL `integrations/github`) ─────────────────────────────────────────

export type CodeHostError = {
  /** Sin respuesta útil (red, 5xx, límite de la API, formato): la pasada falla y pg-boss reintenta. */
  readonly kind: "unavailable";
  readonly reason: string;
};

/** Qué issues de un repositorio se leen: las cambiadas desde una fecha (todas si es nula) o las abiertas. */
export type IssueFilter = { readonly since: Date | null } | { readonly state: "open" };

/**
 * Lecturas del alojamiento de código con la instalación de la App de la organización (D17, D28).
 * Los listados se recorren enteros; `null` = el recurso no existe o la App no lo ve.
 */
export interface CodeHost {
  repositories(): AsyncResult<UpstreamRepository[], CodeHostError>;
  repository(externalId: number): AsyncResult<UpstreamRepository | null, CodeHostError>;
  /** `canonical` = `github.com/org/repo`. Lista vacía = el repo se ve y no tiene ninguna. */
  issues(
    canonical: string,
    filter: IssueFilter,
  ): AsyncResult<UpstreamIssue[] | null, CodeHostError>;
  /** Una issue transferida se encuentra por su número de antes, y viene con su repo y número de ahora. */
  issue(canonical: string, number: number): AsyncResult<IssueLookup, CodeHostError>;
  /** Issue por su id global (el de los items de los Projects). */
  issueByNodeId(nodeId: string): AsyncResult<UpstreamIssue | null, CodeHostError>;
  /** Cuándo se instaló la App: las PRs anteriores no se importan (D75). */
  installedAt(): AsyncResult<Date, CodeHostError>;
  /** PRs actualizadas desde `since` (incluida), de la más reciente a la más antigua. */
  changeRequests(
    canonical: string,
    since: Date,
  ): AsyncResult<UpstreamChangeRequest[], CodeHostError>;
  changeRequest(
    canonical: string,
    number: number,
  ): AsyncResult<UpstreamChangeRequest | null, CodeHostError>;
  /** CI terminado de un SHA (check suites y cada intento de los workflow runs, D90). */
  checks(canonical: string, headSha: string): AsyncResult<UpstreamCheck[], CodeHostError>;
}

/**
 * Aviso de un webhook, ya traducido (D121): dice qué recurso releer, no su estado. Viaja como datos
 * de un job, así que solo lleva valores JSON.
 */
export type CodeHostSignal =
  | { readonly kind: "issue"; readonly repository: UpstreamRepository; readonly number: number }
  | {
      readonly kind: "issue_deleted";
      readonly repository: UpstreamRepository;
      readonly number: number;
    }
  | {
      readonly kind: "issue_transferred";
      readonly repository: UpstreamRepository;
      readonly number: number;
      readonly to: { readonly repository: UpstreamRepository; readonly number: number };
    }
  | {
      readonly kind: "branch_created";
      readonly repository: UpstreamRepository;
      readonly branch: string;
      /** ISO 8601: cuándo llegó el aviso (la fecha de creación de la rama, D122). */
      readonly at: string;
    }
  | { readonly kind: "repository"; readonly externalId: number }
  | { readonly kind: "project_item"; readonly nodeId: string }
  /** `pull_request` y `pull_request_review`: se relee la PR entera. */
  | {
      readonly kind: "change_request";
      readonly repository: UpstreamRepository;
      readonly number: number;
    }
  /** `check_suite` y `workflow_run` terminados: se relee el CI de ese SHA. */
  | {
      readonly kind: "checks";
      readonly repository: UpstreamRepository;
      readonly headSha: string;
      readonly headBranch: string | null;
    };

/** Lo que cambió en las issues y obliga a recalcular imputaciones (05 § Recálculo). */
export type WorkItemChange =
  | { readonly kind: "work_items"; readonly ids: readonly WorkItemId[] }
  | {
      readonly kind: "branches";
      readonly repositoryId: RepositoryId;
      readonly branches: readonly string[];
    }
  | {
      readonly kind: "issues";
      readonly repositoryId: RepositoryId;
      readonly numbers: readonly number[];
    };

export interface StoredRepository {
  readonly id: RepositoryId;
  readonly externalId: number | null;
  readonly canonical: string;
  readonly issuesSyncedAt: Date | null;
  readonly changeRequestsSyncedAt: Date | null;
}

export interface SavedChangeRequest {
  readonly id: ChangeRequestId;
  /** Estado antes de esta lectura; nulo si es nueva. */
  readonly previousState: ChangeRequestState | null;
}

/** Lo que decide si las heads de las PRs de un repo son ramas de integración (05, D75). */
export interface IntegrationFacts {
  readonly defaultBranch: string | null;
  readonly changeRequests: readonly {
    readonly id: ChangeRequestId;
    readonly headBranch: string;
    readonly baseBranch: string;
    readonly headIntegration: boolean;
  }[];
  /** Ramas vinculadas a alguna issue del repo. */
  readonly linkedBranches: ReadonlySet<string>;
  /** Números de las issues del repo. */
  readonly issueNumbers: ReadonlySet<number>;
}

export interface StoredWorkItem {
  readonly id: WorkItemId;
  readonly repositoryId: RepositoryId;
  readonly number: number;
  readonly link: StoredLink;
  readonly deleted: boolean;
}

export interface SavedIssue {
  readonly workItem: StoredWorkItem;
  readonly created: boolean;
  /** Ramas vinculadas que no tenía. */
  readonly newBranches: readonly string[];
}

/** Persistencia de lo que viene del alojamiento de código (repos, issues, ramas, webhooks). */
export interface CodeRepository {
  /**
   * Alta o actualización por id externo (o por nombre, si se creó sin él). Un nombre nuevo pasa a
   * `canonical` y el anterior a los alias (D118). La rama por defecto y la visibilidad solo se
   * escriben si vienen.
   */
  upsertRepository(repository: UpstreamRepository): Promise<StoredRepository>;
  /** Repositorios de la App (con id externo). */
  listRepositories(): Promise<StoredRepository[]>;
  setIssuesSyncedAt(id: RepositoryId, at: Date): Promise<void>;
  findWorkItem(repositoryId: RepositoryId, number: number): Promise<StoredWorkItem | null>;
  /**
   * Guarda la issue (alta o cambios: título, estado, tipo, etiquetas, cierre, enlace con la partida),
   * añade sus ramas vinculadas y sus reaperturas (nunca borra ninguna, D118, D121).
   */
  saveIssue(
    repository: StoredRepository,
    issue: UpstreamIssue,
    link: ChargeCodeLink,
  ): Promise<SavedIssue>;
  /**
   * Issue transferida (D118): el mismo work item pasa al repo y número nuevos y el antiguo queda
   * como alias. `false` si ya hay un work item en el destino (no se fusionan).
   */
  moveWorkItem(id: WorkItemId, to: StoredRepository, number: number): Promise<boolean>;
  /** Números de las issues del repo guardadas como abiertas y no borradas. */
  openIssueNumbers(repositoryId: RepositoryId): Promise<number[]>;
  /** Issue borrada: se marca y conserva sus usos (D118). */
  markWorkItemDeleted(id: WorkItemId, at: Date): Promise<void>;
  /** Creación de una rama (D122); `false` si ya estaba. */
  insertBranch(repositoryId: RepositoryId, name: string, at: Date): Promise<boolean>;
  /** Partida conocida con ese id de tarea, si existe (viva o no). */
  resolveChargeCodeRef(ref: string): Promise<ChargeCodeResolution | null>;
  /** Issues con un id en el campo «Redmine» que aún no casa con ninguna partida. */
  pendingLinks(): Promise<{ readonly id: WorkItemId; readonly ref: string }[]>;
  setLink(id: WorkItemId, link: ChargeCodeLink): Promise<void>;
  setChangeRequestsSyncedAt(id: RepositoryId, at: Date): Promise<void>;
  hasChangeRequest(repositoryId: RepositoryId, number: number): Promise<boolean>;
  /**
   * Guarda la PR (alta o cambios), reescribe sus issues de cierre y añade o actualiza sus revisiones
   * (nunca las borra).
   */
  saveChangeRequest(
    repository: StoredRepository,
    changeRequest: UpstreamChangeRequest,
    closingWorkItems: readonly WorkItemId[],
  ): Promise<SavedChangeRequest>;
  /** Añade o actualiza el CI de la PR; nunca borra (una head anterior en rojo sigue contando). */
  saveChecks(id: ChangeRequestId, checks: readonly UpstreamCheck[]): Promise<void>;
  /** PRs con esa head: por SHA o, si aún no se releyó la PR, abiertas con esa rama. */
  changeRequestsAtHead(
    repositoryId: RepositoryId,
    headSha: string,
    headBranch: string | null,
  ): Promise<ChangeRequestId[]>;
  integrationFacts(repositoryId: RepositoryId): Promise<IntegrationFacts>;
  setHeadIntegration(ids: readonly ChangeRequestId[], value: boolean): Promise<void>;
  /** Dedupe de webhooks (D121): `false` si ese aviso ya llegó. */
  recordDelivery(deliveryId: string, event: string, at: Date): Promise<boolean>;
  forgetDelivery(deliveryId: string): Promise<void>;
  pruneDeliveries(before: Date): Promise<number>;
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
  /** Las partidas dadas por borradas desde `since`, de cualquier proyecto. */
  chargeCodesDeletedSince(since: Date): Promise<ChargeCode[]>;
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
  /**
   * Upsert por id externo. Con una lectura completa (`complete`: la clave ve las horas de todos), las
   * del rango del proyecto que no llegan se marcan borradas; sin ella, siguen (D52).
   */
  syncTimeEntries(
    projectId: ProjectId,
    entries: readonly (TrackerTimeEntry & { personId: PersonId | null })[],
    range: { from: Day; to: Day; complete: boolean },
    at: Date,
  ): Promise<{ written: number; deleted: number }>;
}
