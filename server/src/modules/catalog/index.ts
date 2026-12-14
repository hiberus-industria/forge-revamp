// API pública del módulo catalog: lo único que pueden importar otros módulos, integraciones y main/.
import type { AuditRecorder } from "../../shared/audit/index.ts";
import type { Database } from "../../shared/db/client.ts";
import { type Clock, dayOf } from "../../shared/kernel/index.ts";
import type { SweepRecorder } from "../../shared/sweeps/index.ts";
import { clientRoutes, projectRoutes, redmineRoutes } from "./adapters/in/http.ts";
import { postgresCatalogLookups } from "./adapters/out/postgres-catalog-lookups.ts";
import { postgresCatalogRepository } from "./adapters/out/postgres-catalog-repository.ts";
import { clients } from "./application/clients.ts";
import type { CatalogLookups } from "./application/lookups.ts";
import type { TrackerKeySource, WorkTracker } from "./application/ports.ts";
import { projects } from "./application/projects.ts";
import { SYNC_TRACKER_JOB, type SyncTracker, syncTracker } from "./application/sync-tracker.ts";
import type { ChargeCodeId } from "./domain/charge-code.ts";

export {
  type BranchKey,
  type CatalogLookups,
  type IssueKey,
  keyOf,
} from "./application/lookups.ts";
export type {
  TrackerError,
  TrackerKeySource,
  TrackerProject,
  TrackerSession,
  TrackerTimeEntry,
  WorkTracker,
} from "./application/ports.ts";
export {
  SYNC_TRACKER_JOB,
  type SyncError,
  type SyncResult,
  type SyncTracker,
  timeEntriesFrom,
} from "./application/sync-tracker.ts";
export type {
  ChargeCode,
  ChargeCodeError,
  ChargeCodeId,
  TaskLookup,
  UpstreamTask,
} from "./domain/charge-code.ts";
export type { Client, ClientId } from "./domain/client.ts";
export type { Project, ProjectId } from "./domain/project.ts";
export type { RepositoryId, WorkItemId } from "./domain/work-item.ts";

/** Lecturas del catálogo para la imputación (attribution → catalog, 03). */
export const createCatalogLookups = (db: Database): CatalogLookups => postgresCatalogLookups(db);

export interface CatalogModule {
  /** Proyectos de Redmine por decidir: sin alta, sin descartar y con horas recientes (D95, D148). */
  undecidedProjects(): Promise<number>;
  /** Job `catalog.syncRedmine`; solo lo ejecuta el worker. Nulo sin gestor de tareas. */
  readonly sync: SyncTracker | null;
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
  return {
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
