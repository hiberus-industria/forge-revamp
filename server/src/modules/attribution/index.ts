// API pública del módulo attribution: lo único que pueden importar otros módulos y main/.
import type { AuditRecorder } from "../../shared/audit/index.ts";
import type { Database } from "../../shared/db/client.ts";
import type { Clock, Period } from "../../shared/kernel/index.ts";
import type { SweepRecorder } from "../../shared/sweeps/index.ts";
import type { CatalogLookups } from "../catalog/index.ts";
import type { UsageReads } from "../usage/index.ts";
import { postgresAttributionRepository } from "./adapters/out/postgres-attribution-repository.ts";
import { type AttributionCommands, attributionCommands } from "./application/commands.ts";
import {
  type ProcessResult,
  type RecomputeScope,
  type ResolveRunResult,
  recompute,
  runResolve,
} from "./application/engine.ts";

export type {
  ActiveContextError,
  AssignError,
  AttributionCommands,
  DayError,
} from "./application/commands.ts";
export {
  type ProcessResult,
  RECOMPUTE_JOB,
  RESOLVE_JOB,
  type RecomputeScope,
  type ResolveRunResult,
} from "./application/engine.ts";
export type { StoredAttribution } from "./application/ports.ts";
export type {
  ChargeCodeSource,
  Resolution,
  Target,
  WorkItemSource,
} from "./domain/attribution.ts";
export { issueNumberFromBranch } from "./domain/branch.ts";

export interface AttributionModule extends AttributionCommands {
  /** Barrido `attribution.resolve` (D102); solo lo ejecuta el worker. */
  readonly sweep: () => Promise<ResolveRunResult>;
  /** `attribution.recompute` con el ámbito mínimo (05 § Recálculo); solo lo ejecuta el worker. */
  readonly recompute: (scope: RecomputeScope) => Promise<ProcessResult>;
}

export const createAttributionModule = (deps: {
  db: Database;
  usage: Pick<UsageReads, "changedAfter" | "byIds" | "onBranches" | "idsOnDay">;
  catalog: CatalogLookups;
  periods: { closedPeriods(): Promise<ReadonlySet<Period>> };
  audit: AuditRecorder;
  sweeps: SweepRecorder;
  clock: Clock;
}): AttributionModule => {
  const engine = { ...deps, repository: postgresAttributionRepository(deps.db) };
  return {
    ...attributionCommands(engine),
    sweep: runResolve(engine),
    recompute: recompute(engine),
  };
};
