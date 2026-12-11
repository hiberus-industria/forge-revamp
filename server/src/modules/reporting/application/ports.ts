import type { Id, Period } from "../../../shared/kernel/index.ts";
import type { DailyCost } from "../domain/month-spend.ts";

export interface ReportingRepository {
  /** Gasto de una persona en un mes por día (Madrid) y suscripción, de `reporting.v_event_costs`. */
  dailyCosts(personId: Id<"Person">, period: Period): Promise<readonly DailyCost[]>;
}

/** Si una persona existe (lo da identity): para el `personId` de un manager (D92). */
export type PersonExists = (personId: Id<"Person">) => Promise<boolean>;
