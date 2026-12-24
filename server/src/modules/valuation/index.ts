// API pública del módulo valuation: lo único que pueden importar otros módulos y main/.
import type { AuditRecorder } from "../../shared/audit/index.ts";
import type { Database } from "../../shared/db/client.ts";
import type { Clock, Decimal, Id, Period, WorkCalendar } from "../../shared/kernel/index.ts";
import type { SweepRecorder } from "../../shared/sweeps/index.ts";
import type { ClosedGuard } from "../periods/index.ts";
import type { AliasUses, ReferenceData, ResolveModel } from "../pricing/index.ts";
import { periodRoutes } from "./adapters/in/period-close-http.ts";
import { postgresEventCosts } from "./adapters/out/postgres-event-costs.ts";
import { postgresPeriodCloseRepository } from "./adapters/out/postgres-period-close-repository.ts";
import { postgresValuationRepository } from "./adapters/out/postgres-valuation-repository.ts";
import {
  type CloseWarning,
  type PeriodClose,
  type PeriodsPort,
  periodClose,
} from "./application/period-close.ts";
import { runValuation, type ValuationDeps, type ValuationRunResult } from "./application/sweep.ts";

export type { CloseWarning, PeriodClose, PeriodSummary } from "./application/period-close.ts";
export { VALUE_JOB, type ValuationRunResult } from "./application/sweep.ts";
export type { PendingReason, UnitsMethod } from "./domain/valuation.ts";

export interface ValuationModule {
  /** Barrido `valuation.value` (D102); solo lo ejecuta el worker. */
  readonly sweep: () => Promise<ValuationRunResult>;
  /** Usos sin valorar por alias por decidir: el efecto en Catálogo (pricing.UnvaluedUses). */
  countByAlias(): Promise<ReadonlyMap<string, number>>;
  /** Suscripción que más usa un alias: la tarifa API de un modelo decidido (pricing.AliasUses). */
  readonly mainSubscription: AliasUses["mainSubscription"];
}

/** Valoración sin el barrido: lo que lee la API (Catálogo). */
export const createValuationReads = (
  db: Database,
): Pick<ValuationModule, "countByAlias" | "mainSubscription"> => {
  const repository = postgresValuationRepository(db);
  return {
    countByAlias: () => repository.pendingByAlias(),
    mainSubscription: repository.mainSubscription,
  };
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
  periods: { closedPeriods(): Promise<ReadonlySet<Period>>; guard: ClosedGuard };
  sweeps: SweepRecorder;
  clock: Clock;
}): ValuationModule => {
  const repository = postgresValuationRepository(deps.db, deps.periods.guard);
  return {
    sweep: runValuation({ ...deps, repository }),
    countByAlias: () => repository.pendingByAlias(),
    mainSubscription: repository.mainSubscription,
  };
};

/** Cierre de mes (P3.3a): el servicio y sus rutas `/v1/periods` (manager). */
export const createPeriodClose = (deps: {
  db: Database;
  periods: PeriodsPort;
  audit: AuditRecorder;
  calendar: WorkCalendar;
  clock: Clock;
  launch: Period | null;
  warnings: (before: Date) => Promise<readonly CloseWarning[]>;
}): { service: PeriodClose; routes: ReturnType<typeof periodRoutes> } => {
  const service = periodClose({ ...deps, repository: postgresPeriodCloseRepository(deps.db) });
  return { service, routes: periodRoutes(service) };
};
