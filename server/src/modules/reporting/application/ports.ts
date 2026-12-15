import type { Day, Decimal, Id, Period } from "../../../shared/kernel/index.ts";
import type { DailyCost } from "../domain/month-spend.ts";
import type { IssueCandidate, IssueSession } from "../domain/week-issues.ts";

export interface ReportingRepository {
  /** Gasto de una persona en un mes por día (Madrid) y suscripción, de `reporting.v_event_costs`. */
  dailyCosts(personId: Id<"Person">, period: Period): Promise<readonly DailyCost[]>;
  /** Días del mes confirmados en «Horas» (`timesheets.daily_timesheets`). */
  confirmedDays(personId: Id<"Person">, period: Period): Promise<ReadonlySet<Day>>;
  /**
   * Issues con uso de la persona imputado a ellas en la semana, o cerradas en la semana con algún
   * uso suyo; con su coste hasta el final de la semana (D165).
   */
  weekIssues(
    personId: Id<"Person">,
    week: { readonly startsAt: Date; readonly endsAt: Date },
  ): Promise<IssueCandidate[]>;
  /**
   * Sesiones de la persona en esas issues dentro del calendario (las de subagentes, en su sesión
   * raíz, D109): por issue, el día de su primera llamada y su coste.
   */
  issueSessions(
    personId: Id<"Person">,
    workItemIds: readonly string[],
    window: { readonly startsAt: Date; readonly endsAt: Date },
  ): Promise<ReadonlyMap<string, IssueSession[]>>;
  /** Coste de la persona en esos días (Madrid). */
  costOnDays(personId: Id<"Person">, days: readonly Day[]): Promise<Decimal>;
}

/** Lo pendiente de «Horas» de una persona (lo da timesheets, D167). */
export interface PendingDays {
  readonly unconfirmed: readonly { readonly day: Day; readonly minutes: number }[];
  readonly rejected: readonly Day[];
}

export type PendingDaysOf = (personId: Id<"Person">) => Promise<PendingDays>;

/** Si una persona existe (lo da identity): para el `personId` de un manager (D92). */
export type PersonExists = (personId: Id<"Person">) => Promise<boolean>;
