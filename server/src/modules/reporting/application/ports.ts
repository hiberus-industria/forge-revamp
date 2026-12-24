import type { Day, Decimal, Id, Period } from "../../../shared/kernel/index.ts";
import type { DailyCost } from "../domain/month-spend.ts";
import type { WeekIssueFacts } from "../domain/reading-rules.ts";
import type { SweepRun } from "../domain/server-health.ts";
import type { TeamChangeRequest, TeamSession, TeamUse } from "../domain/team.ts";
import type { IssueCandidate, IssueSession } from "../domain/week-issues.ts";
import type { WorkUnit } from "../domain/work-units.ts";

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
  /** Nombre de la persona (cabecera del Tu trabajo que abre un manager, D92). */
  personName(personId: Id<"Person">): Promise<string | null>;
}

/** Lo pendiente de «Horas» de una persona (lo da timesheets, D167). */
export interface PendingDays {
  readonly unconfirmed: readonly { readonly day: Day; readonly minutes: number }[];
  readonly rejected: readonly Day[];
}

export type PendingDaysOf = (personId: Id<"Person">) => Promise<PendingDays>;

/** Si una persona existe (lo da identity): para el `personId` de un manager (D92). */
export type PersonExists = (personId: Id<"Person">) => Promise<boolean>;

/** Un trabajo de pg-boss cuyo último intento falló (D138, D171). */
export interface FailedJob {
  readonly queue: string;
  readonly failedAt: Date;
  /** Mensaje del error, p. ej. «models.dev: unavailable: 503». */
  readonly error: string | null;
}

/** Una issue cuyo campo «Redmine» no lleva a una tarea válida (D67, D153). */
export interface ChargeCodeIssue {
  readonly workItemId: Id<"WorkItem">;
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  readonly error: "not_found" | "closed" | "unknown_project" | "conflict";
  readonly chargeCodeRef: string | null;
}

/** Lecturas de Salud de otros esquemas y de pg-boss (reporting solo lee). */
export interface HealthRepository {
  sweepRuns(): Promise<SweepRun[]>;
  /** Trabajos cuyo último intento (misma cola y misma clave o datos) falló desde `since`. */
  failedJobs(since: Date): Promise<FailedJob[]>;
  pendingValuations(): Promise<{
    byReason: Record<string, number>;
    undecidedModels: number;
  }>;
  /** Usos ingeridos antes de `olderThan` sin valoración ni motivo, y sin imputación. */
  unknownPending(olderThan: Date): Promise<{ valuation: number; attribution: number }>;
  chargeCodeIssues(): Promise<ChargeCodeIssue[]>;
  missingPriceProviders(): Promise<string[]>;
  lastWebhookAt(): Promise<Date | null>;
}

// ── Unidad de trabajo (P3.4a) ────────────────────────────────────────────────────────────────

/** Una sesión de la ficha: la sesión entera y lo que la issue pone en ella (D185). */
export interface UnitSession {
  readonly rootSessionId: string;
  readonly personId: Id<"Person">;
  readonly toolKind: string;
  readonly startedAt: Date;
  readonly endedAt: Date;
  /** Primera y última llamada de la sesión imputada a la issue. */
  readonly firstIssueAt: Date;
  readonly lastIssueAt: Date;
  readonly issueCalls: number;
  readonly issueCostEur: Decimal;
  readonly calls: number;
  readonly costEur: Decimal;
  readonly peakContextPct: number | null;
  readonly highContext: boolean;
  readonly compactions: number;
  readonly cacheRate: number | null;
  readonly userTurns: number;
}

/** Coste de la issue por modelo y esfuerzo (Equipo, vista 4; la ficha). */
export interface ModelShare {
  readonly modelId: string | null;
  /** Nombre visible del modelo (models.dev); nulo si no se conoce. */
  readonly modelName: string | null;
  readonly effort: string | null;
  readonly costEur: Decimal;
  readonly calls: number;
}

/** Una PR de la issue con sus etapas y señales (D90). */
export interface UnitChangeRequest {
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly createdAt: Date;
  readonly branchCreatedAt: Date | null;
  readonly readyAt: Date | null;
  readonly firstReviewAt: Date | null;
  readonly mergedAt: Date | null;
  readonly closedAt: Date | null;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly changedFiles: number | null;
  readonly commits: number | null;
  readonly reviewRounds: number;
  readonly ciRed: boolean;
  /** Revisiones de personas (no de bots), de la más antigua a la más reciente: hitos del trazo. */
  readonly reviewedAt: readonly Date[];
  /** Primer check en rojo antes del merge (D90): el cuadrado rojo del trazo. */
  readonly ciRedAt: Date | null;
}

/** Miga de la ficha: cliente › proyecto › tarea Redmine (por el campo «Redmine» de la issue). */
export interface UnitPlacement {
  readonly client: { readonly id: string; readonly name: string } | null;
  readonly project: { readonly id: string; readonly name: string } | null;
  readonly chargeCode: {
    readonly id: string;
    readonly name: string;
    readonly number: string | null;
  } | null;
}

export interface TimeWindow {
  readonly startsAt: Date;
  readonly endsAt: Date;
}

export interface WorkUnitRepository {
  /** Filas de `mv_work_units`; con `null`, todas (bajo volumen: 7 personas). */
  workUnits(ids: readonly string[] | null): Promise<WorkUnit[]>;
  /** Issues con usos de la persona (D180) y su parte del coste, hasta el final de la ventana. */
  personCosts(
    personId: Id<"Person">,
    window: TimeWindow | null,
  ): Promise<ReadonlyMap<string, Decimal>>;
  /** Issues con algún uso en la ventana (de la persona, si se da). */
  usedIn(window: TimeWindow, personId: Id<"Person"> | null): Promise<ReadonlySet<string>>;
  /** Último uso de cada issue (de la persona, si se da): su semana es la de sus notas (D186). */
  lastUseAt(
    ids: readonly string[],
    personId: Id<"Person"> | null,
  ): Promise<ReadonlyMap<string, Date>>;
  /** Lo que las reglas R1–R4 necesitan de cada issue en una semana (11 § 4). */
  weekFacts(
    ids: readonly string[],
    scope: TimeWindow & { readonly personId: Id<"Person"> | null },
  ): Promise<ReadonlyMap<string, WeekIssueFacts>>;
  unitSessions(workItemId: string): Promise<UnitSession[]>;
  modelMix(workItemId: string): Promise<ModelShare[]>;
  changeRequestsOf(workItemId: string): Promise<UnitChangeRequest[]>;
  placement(workItemId: string): Promise<UnitPlacement | null>;
  personNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * Sesiones de cada issue en la ventana (de la persona, si se da): el día de su primera llamada a
   * la issue, el coste de esas llamadas y si es sesión con contexto alto (el trazo de Issues).
   */
  traces(
    ids: readonly string[],
    window: TimeWindow,
    personId: Id<"Person"> | null,
  ): Promise<ReadonlyMap<string, IssueSession[]>>;
  /** Nombres de los proyectos (filtro de Issues). */
  projectNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** Etiquetas de la issue en GitHub (ficha). */
  labelsOf(workItemId: string): Promise<readonly string[]>;
  /** Personas con usos en cada issue. */
  personsOf(ids: readonly string[]): Promise<ReadonlyMap<string, Id<"Person">[]>>;
}

/** Lo que Equipo lee de unas issues, además de `WorkUnitRepository` (P3.2b). */
export interface TeamRepository {
  /** Coste por issue, persona, herramienta, modelo y esfuerzo. */
  uses(workItemIds: readonly string[]): Promise<TeamUse[]>;
  /** Sesiones (raíz) con llamadas de cada issue. */
  sessions(workItemIds: readonly string[]): Promise<TeamSession[]>;
  /** PRs de cada issue: CI en rojo antes del merge y cerradas sin merge (D90). */
  changeRequests(workItemIds: readonly string[]): Promise<TeamChangeRequest[]>;
  clientNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * Personas con algún uso en la ventana, esté o no valorado o imputado; con filtros, solo los usos
   * imputados a ese cliente y los de esa herramienta.
   */
  personsWithUse(
    window: TimeWindow,
    filters: { readonly clientId: string | null; readonly toolKind: string | null },
  ): Promise<Id<"Person">[]>;
}
