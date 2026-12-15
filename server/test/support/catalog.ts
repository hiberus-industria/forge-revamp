// Módulo catalog para los tests: con Postgres real y, si el test lo pasa, un gestor de tareas falso.
import {
  type CatalogModule,
  type ChangeRequestId,
  type CodeHost,
  createCatalogModule,
  type TrackerKeySource,
  type WorkItemChange,
  type WorkTracker,
} from "../../src/modules/catalog/index.ts";
import type { AuditRecorder } from "../../src/shared/audit/index.ts";
import type { Database } from "../../src/shared/db/client.ts";
import { type Clock, systemClock } from "../../src/shared/kernel/index.ts";
import { postgresSweepRecorder } from "../../src/shared/sweeps/postgres.ts";

export const testCatalogModule = (deps: {
  db: Database;
  audit: AuditRecorder;
  clock?: Clock;
  tracker?: { source: WorkTracker; keys: TrackerKeySource };
  requestSync?: () => Promise<void>;
  chargeCodesChanged?: (ids: readonly string[]) => Promise<void>;
  codeHost?: CodeHost;
  workItemsChanged?: (change: WorkItemChange) => Promise<void>;
  changeRequestMerged?: (id: ChangeRequestId) => Promise<void>;
}): CatalogModule => {
  const clock = deps.clock ?? systemClock;
  return createCatalogModule({
    db: deps.db,
    audit: deps.audit,
    clock,
    sweeps: postgresSweepRecorder(deps.db, clock),
    ...(deps.tracker ? { tracker: deps.tracker } : {}),
    ...(deps.requestSync ? { requestSync: deps.requestSync } : {}),
    ...(deps.chargeCodesChanged ? { chargeCodesChanged: deps.chargeCodesChanged } : {}),
    ...(deps.codeHost ? { codeHost: deps.codeHost } : {}),
    ...(deps.workItemsChanged ? { workItemsChanged: deps.workItemsChanged } : {}),
    ...(deps.changeRequestMerged ? { changeRequestMerged: deps.changeRequestMerged } : {}),
  });
};
