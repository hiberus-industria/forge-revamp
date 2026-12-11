import type { Period } from "../../../shared/kernel/index.ts";

export interface PeriodRepository {
  /** Meses con estado `closed`. */
  closed(): Promise<Set<Period>>;
}
