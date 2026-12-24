// API pública del módulo catalog: lo único que pueden importar otros módulos, integraciones y main/.
import type { AuditRecorder } from "../../shared/audit/index.ts";
import type { Database } from "../../shared/db/client.ts";
import { type AsyncResult, type Clock, dayOf } from "../../shared/kernel/index.ts";
import type { SweepRecorder } from "../../shared/sweeps/index.ts";
import { clientRoutes, projectRoutes, redmineRoutes } from "./adapters/in/http.ts";
import { postgresCatalogDirectory } from "./adapters/out/postgres-catalog-directory.ts";
import { postgresCatalogLookups } from "./adapters/out/postgres-catalog-lookups.ts";
import { postgresCatalogRepository } from "./adapters/out/postgres-catalog-repository.ts";
import { postgresCodeRepository } from "./adapters/out/postgres-code-repository.ts";
import { clients } from "./application/clients.ts";
import type { CatalogDirectory } from "./application/directory.ts";
import type { CatalogLookups } from "./application/lookups.ts";
import type {
  CodeHost,
  CodeHostSignal,
  TrackerKeySource,
  WorkItemChange,
  WorkTracker,
} from "./application/ports.ts";
import { projects } from "./application/projects.ts";
import {
  type CodeSyncError,
  type CodeSyncResult,
  handleCodeHostSignal,
  syncCodeHost,
} from "./application/sync-code-host.ts";
import { SYNC_TRACKER_JOB, type SyncTracker, syncTracker } from "./application/sync-tracker.ts";
import type { ChangeRequestId } from "./domain/change-request.ts";
import type { ChargeCodeId } from "./domain/charge-code.ts";

export type {
  CatalogDirectory,
  ChargeCodeLabel,
  WorkItemLabel,
} from "./application/directory.ts";
export {
  type BranchKey,
  type CatalogLookups,
  type IssueKey,
  keyOf,
} from "./application/lookups.ts";
export type {
  CodeHost,
  CodeHostError,
  CodeHostSignal,
  IssueFilter,
  TrackerError,
  TrackerKeySource,
  TrackerProject,
  TrackerSession,
  TrackerTimeEntry,
  WorkItemChange,
  WorkTracker,
} from "./application/ports.ts";
export {
  CODE_HOST_SIGNAL_JOB,
  type CodeSyncError,
  type CodeSyncResult,
  SYNC_CODE_HOST_JOB,
} from "./application/sync-code-host.ts";
export {
  SYNC_TRACKER_JOB,
  type SyncError,
  type SyncResult,
  type SyncTracker,
  timeEntriesFrom,
} from "./application/sync-tracker.ts";
export {
  type ChangeRequestId,
  type ChangeRequestState,
  type CheckKind,
  type CiSignals,
  ciSignals,
  isIntegrationBranch,
  type ReviewState,
  reviewRounds,
  type UpstreamChangeRequest,
  type UpstreamCheck,
  type UpstreamReview,
} from "./domain/change-request.ts";
export type {
  ChargeCode,
  ChargeCodeError,
  ChargeCodeId,
  TaskLookup,
  UpstreamTask,
} from "./domain/charge-code.ts";
export type { Client, ClientId } from "./domain/client.ts";
export type { Project, ProjectId } from "./domain/project.ts";
export type {
  IssueLookup,
  RepositoryId,
  RepositoryVisibility,
  UpstreamIssue,
  UpstreamRepository,
  WorkItemId,
} from "./domain/work-item.ts";

/** Lecturas del catálogo para la imputación (attribution → catalog, 03). */
export const createCatalogLookups = (db: Database): CatalogLookups => postgresCatalogLookups(db);

/** Lecturas del catálogo para «Horas» (timesheets → catalog, 03). */
export const createCatalogDirectory = (db: Database): CatalogDirectory =>
  postgresCatalogDirectory(db);

export interface CatalogModule {
  /** Proyectos de Redmine por decidir: sin alta, sin descartar y con horas recientes (D95, D148). */
  undecidedProjects(): Promise<number>;
  /** Job `catalog.syncRedmine`; solo lo ejecuta el worker. Nulo sin gestor de tareas. */
  readonly sync: SyncTracker | null;
  /** Alojamiento de código (GitHub, P2.3c); `sync` y `handle` solo en el worker y con la App. */
  readonly code: {
    /** Job `catalog.syncGithub`. */
    readonly sync: (() => AsyncResult<CodeSyncResult, CodeSyncError>) | null;
    /** Job `catalog.githubSignal`: relee lo que dice un webhook. */
    readonly handle:
      | ((signal: CodeHostSignal) => AsyncResult<{ recomputes: number }, CodeSyncError>)
      | null;
    /** Dedupe de webhooks (D121). */
    readonly recordDelivery: (deliveryId: string, event: string) => Promise<boolean>;
    readonly forgetDelivery: (deliveryId: string) => Promise<void>;
  };
  /** Rutas de manager: `/v1/clients`, `/v1/projects`, `/v1/redmine/candidates`, `/v1/catalog/redmine-sync`. */
  readonly routes: {
    readonly clients: ReturnType<typeof clientRoutes>;
    readonly projects: ReturnType<typeof projectRoutes>;
    readonly candidates: ReturnType<typeof redmineRoutes>["candidates"];
    readonly sync: ReturnType<typeof redmineRoutes>["sync"];
  };
}

export const createCatalogModule = (deps: {
  db: Database;
  audit: AuditRecorder;
  clock: Clock;
  sweeps: SweepRecorder;
  /** Encola `catalog.syncRedmine` («Sincronizar»). */
  requestSync?: () => Promise<void>;
  /** Lectura del gestor de tareas con las claves personales (worker); sin ella no sincroniza. */
  tracker?: { source: WorkTracker; keys: TrackerKeySource };
  /** Partidas cuyo cambio afecta a la imputación: se recalculan sus usos (D119, D147). */
  chargeCodesChanged?: (ids: readonly ChargeCodeId[]) => Promise<void>;
  /** Lectura de GitHub con la App (worker); sin ella no se sincronizan issues. */
  codeHost?: CodeHost;
  /** Issues cuyo cambio afecta a la imputación (campo «Redmine», ramas, issues nuevas). */
  workItemsChanged?: (change: WorkItemChange) => Promise<void>;
  /** PR recién mergeada: su comentario de coste se publica ya (P3.1). */
  changeRequestMerged?: (id: ChangeRequestId) => Promise<void>;
}): CatalogModule => {
  const repository = postgresCatalogRepository(deps.db);
  const chargeCodesChanged = deps.chargeCodesChanged ?? (async () => {});
  const app = { repository, audit: deps.audit, clock: deps.clock };
  const projectService = projects({ ...app, chargeCodesChanged });
  const requestSync = deps.requestSync ?? (async () => {});
  const redmine = redmineRoutes({
    projects: projectService,
    today: () => dayOf(deps.clock.now()),
    lastSyncAt: () => deps.sweeps.lastSucceededAt(SYNC_TRACKER_JOB),
    requestSync,
  });
  const code = postgresCodeRepository(deps.db);
  const codeDeps = deps.codeHost
    ? {
        code,
        catalog: repository,
        host: deps.codeHost,
        tracker: deps.tracker ? { source: deps.tracker.source, keys: deps.tracker.keys } : null,
        sweeps: deps.sweeps,
        clock: deps.clock,
        recompute: deps.workItemsChanged ?? (async () => {}),
        merged: deps.changeRequestMerged ?? (async () => {}),
      }
    : null;
  return {
    code: {
      sync: codeDeps ? syncCodeHost(codeDeps) : null,
      handle: codeDeps ? handleCodeHostSignal(codeDeps) : null,
      recordDelivery: (id, event) => code.recordDelivery(id, event, deps.clock.now()),
      forgetDelivery: (id) => code.forgetDelivery(id),
    },
    undecidedProjects: () => repository.countUndecided(dayOf(deps.clock.now())),
    sync: deps.tracker
      ? syncTracker({
          repository,
          tracker: deps.tracker.source,
          keys: deps.tracker.keys,
          sweeps: deps.sweeps,
          clock: deps.clock,
          chargeCodesChanged,
        })
      : null,
    routes: {
      clients: clientRoutes(clients(app)),
      projects: projectRoutes(projectService, requestSync),
      candidates: redmine.candidates,
      sync: redmine.sync,
    },
  };
};
