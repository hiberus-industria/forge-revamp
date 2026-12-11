// API pública del módulo periods (D115): el estado abierto/cerrado de cada mes. Lo leen pricing,
// valuation y, más adelante, attribution y timesheets. Cerrar y reabrir llegan con P3.3.
import type { Database } from "../../shared/db/client.ts";
import type { Period } from "../../shared/kernel/index.ts";
import { postgresPeriodRepository } from "./adapters/out/postgres-period-repository.ts";
import { isClosedIn } from "./domain/period-status.ts";

export type { PeriodStatus } from "./domain/period-status.ts";

export interface PeriodsModule {
  isClosed(period: Period): Promise<boolean>;
  /** Todos los meses cerrados (pocos: uno por mes desde el despliegue). */
  closedPeriods(): Promise<ReadonlySet<Period>>;
}

export const createPeriodsModule = (deps: { db: Database }): PeriodsModule => {
  const repository = postgresPeriodRepository(deps.db);
  return {
    isClosed: async (period) => isClosedIn(await repository.closed(), period),
    closedPeriods: () => repository.closed(),
  };
};
