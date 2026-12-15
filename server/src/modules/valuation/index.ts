// API pública del módulo valuation: lo único que pueden importar otros módulos y main/.
import type { Database } from "../../shared/db/client.ts";
import type { Clock, Decimal, Id, Period } from "../../shared/kernel/index.ts";
import type { SweepRecorder } from "../../shared/sweeps/index.ts";
import type { ReferenceData, ResolveModel } from "../pricing/index.ts";
import { postgresEventCosts } from "./adapters/out/postgres-event-costs.ts";
import { postgresValuationRepository } from "./adapters/out/postgres-valuation-repository.ts";
import { runValuation, type ValuationDeps, type ValuationRunResult } from "./application/sweep.ts";

export { VALUE_JOB, type ValuationRunResult } from "./application/sweep.ts";
export type { PendingReason, UnitsMethod } from "./domain/valuation.ts";

export interface ValuationModule {
  /** Barrido `valuation.value` (D102); solo lo ejecuta el worker. */
  readonly sweep: () => Promise<ValuationRunResult>;
  /** Usos sin valorar por alias por decidir: el efecto en Catálogo (pricing.UnvaluedUses). */
  countByAlias(): Promise<ReadonlyMap<string, number>>;
}

/** Valoración sin el barrido: lo que lee la API (Catálogo). */
export const createValuationReads = (db: Database): Pick<ValuationModule, "countByAlias"> => {
  const repository = postgresValuationRepository(db);
  return { countByAlias: () => repository.pendingByAlias() };
};

/** Coste en euros de cada uso valorado (los sin valorar no salen): lo lee «Horas» (timesheets → valuation). */
export type EventCosts = (
  ids: readonly Id<"UsageEvent">[],
) => Promise<ReadonlyMap<Id<"UsageEvent">, Decimal>>;

export const createEventCosts = (db: Database): EventCosts => postgresEventCosts(db);

export const createValuationModule = (deps: {
  db: Database;
  usage: ValuationDeps["usage"];
  pricing: { reference: ReferenceData; resolveModel: ResolveModel };
  periods: { closedPeriods(): Promise<ReadonlySet<Period>> };
  sweeps: SweepRecorder;
  clock: Clock;
}): ValuationModule => {
  const repository = postgresValuationRepository(deps.db);
  return {
    sweep: runValuation({ ...deps, repository }),
    countByAlias: () => repository.pendingByAlias(),
  };
};
