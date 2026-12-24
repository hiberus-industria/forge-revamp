// API pública del módulo timesheets (03): «Horas» (D62), el calendario laboral en la API (D108) y
// el contexto activo de la persona (`forge use`).
import type { AuditRecorder } from "../../shared/audit/index.ts";
import type { Database } from "../../shared/db/client.ts";
import { withExclusiveLock } from "../../shared/db/locks.ts";
import type { Clock, Day, Period, WorkCalendar } from "../../shared/kernel/index.ts";
import {
  type AttributionCommands,
  attributionFingerprint,
  type PersonDay,
  type ResolveNowQuery,
} from "../attribution/index.ts";
import type { CatalogDirectory } from "../catalog/index.ts";
import type { UsageReads } from "../usage/index.ts";
import type { EventCosts } from "../valuation/index.ts";
import { timesheetRoutes, workCalendarRoutes } from "./adapters/in/http.ts";
import { postgresExportRepository } from "./adapters/out/postgres-export-repository.ts";
import { postgresTimesheetRepository } from "./adapters/out/postgres-timesheet-repository.ts";
import { activeContexts } from "./application/active-context.ts";
import { type ExportOutcome, timeEntryExport } from "./application/export.ts";
import type { ExportKeys, PersonDayRef, PersonId, TimeEntrySink } from "./application/ports.ts";
import { type CurrentTarget, type PendingDays, timesheets } from "./application/timesheets.ts";

export type { ExportOutcome } from "./application/export.ts";
export type {
  ExportKeys,
  NewTrackerEntry,
  PersonDayRef,
  SinkError,
  TimeEntrySink,
  TimeEntrySinkSession,
} from "./application/ports.ts";
export type {
  CurrentTarget,
  DaySummary,
  DayView,
  PendingDays,
  TimesheetError,
} from "./application/timesheets.ts";
export type { TrackerEntry } from "./domain/time-entry-export.ts";
export { FORGE_MARKER } from "./domain/time-entry-export.ts";

/** Envía al gestor las horas de un día confirmado (`{ personId, day }`, D160). */
export const EXPORT_JOB = "timesheets.export";
/** Encola los días con horas por enviar: cada hora y al guardar una clave (`{ personId? }`). */
export const EXPORT_PENDING_JOB = "timesheets.exportPending";

export interface TimesheetsModule {
  /** Rehace las líneas de los días cuya imputación cambió (`attribution.daysChanged`). */
  refreshDays(days: readonly PersonDay[]): Promise<void>;
  /** Días pasados sin confirmar o con un envío rechazado (contador «Horas» del menú, D167). */
  unconfirmedDays(personId: PersonId): Promise<number>;
  /** Lo pendiente de «Horas», día a día (Tu trabajo, D165). */
  pendingDays(personId: PersonId): Promise<PendingDays>;
  /** Dónde se imputaría ahora un uso en ese repo y rama, con etiquetas (`GET /me/context`). */
  currentTarget(personId: PersonId, query: ResolveNowQuery): Promise<CurrentTarget>;
  /** Envía un día confirmado al gestor (job `timesheets.export`). */
  exportDay(personId: PersonId, day: Day): Promise<ExportOutcome>;
  /**
   * Días con horas por enviar: todos los `pending` y fallidos transitorios (cron) o, de una persona
   * que acaba de guardar su clave, también los rechazados (D160).
   */
  pendingExports(filter: {
    personId?: PersonId;
    includeRejected: boolean;
  }): Promise<PersonDayRef[]>;
  /** Si la persona tiene entradas de Forge vivas en el gestor (D120). */
  hasSentEntries(personId: PersonId): Promise<boolean>;
  /** Último envío al gestor de la persona (`GET /me/credentials/redmine`). */
  lastSentAt(personId: PersonId): Promise<Date | null>;
  /** `/v1/me/timesheets`, `/v1/me/assign-targets`, `/v1/me/active-context` y `/v1/work-calendar`. */
  readonly routes: ReturnType<typeof timesheetRoutes> & {
    readonly workCalendar: ReturnType<typeof workCalendarRoutes>;
  };
}

export const createTimesheetsModule = (deps: {
  db: Database;
  usage: Pick<UsageReads, "between" | "activeDays">;
  /** Se lee al llamar: attribution se crea después (necesita `refreshDays`). */
  attribution: () => AttributionCommands;
  catalog: CatalogDirectory;
  costs: EventCosts;
  periods: { closedPeriods(): Promise<ReadonlySet<Period>> };
  calendar: WorkCalendar;
  audit: AuditRecorder;
  clock: Clock;
  /** Si el dispositivo es de la persona y sigue activo (identity). */
  deviceOwned: (personId: PersonId, deviceId: string) => Promise<boolean>;
  /** Tras confirmar un día: encola su envío (`timesheets.export`). */
  exportRequested: (ref: PersonDayRef) => void;
  /** Gestor de tareas donde escribir las horas; nulo si no hay (todo queda pendiente). */
  sink?: TimeEntrySink | null;
  /** Clave de cada persona (identity); sin ella, nada se envía. */
  keys?: ExportKeys;
}): TimesheetsModule => {
  const attribution: AttributionCommands = {
    assign: (...a) => deps.attribution().assign(...a),
    unassign: (...a) => deps.attribution().unassign(...a),
    confirmDay: (...a) => deps.attribution().confirmDay(...a),
    reopenDay: (...a) => deps.attribution().reopenDay(...a),
    setActiveContext: (...a) => deps.attribution().setActiveContext(...a),
    clearActiveContext: (...a) => deps.attribution().clearActiveContext(...a),
    resolveNow: (...a) => deps.attribution().resolveNow(...a),
    attributionsFor: (...a) => deps.attribution().attributionsFor(...a),
  };
  const exports = postgresExportRepository(deps.db);
  const service = timesheets({
    repository: postgresTimesheetRepository(deps.db),
    usage: deps.usage,
    attribution,
    fingerprint: attributionFingerprint,
    catalog: deps.catalog,
    costs: deps.costs,
    periods: deps.periods,
    calendar: deps.calendar,
    clock: deps.clock,
    lock: (key, fn) => withExclusiveLock(deps.db, key, fn),
    exports,
    confirmed: (personId, day) => deps.exportRequested({ personId, day }),
  });
  const exporter = timeEntryExport({
    repository: exports,
    sink: deps.sink ?? null,
    keys: deps.keys ?? { keyOf: async () => null, markInvalid: async () => {} },
    view: (personId, day) => service.view(personId, day),
    catalog: deps.catalog,
    audit: deps.audit,
    clock: deps.clock,
    lock: (key, fn) => withExclusiveLock(deps.db, key, fn),
  });
  return {
    exportDay: (personId, day) => exporter.exportDay(personId, day),
    pendingExports: (filter) => exporter.pendingDays(filter),
    hasSentEntries: (personId) => exports.hasSentEntries(personId),
    lastSentAt: (personId) => exports.lastSentAt(personId),
    refreshDays: (days) => service.refreshDays(days),
    unconfirmedDays: (personId) => service.unconfirmedDays(personId),
    pendingDays: (personId) => service.pending(personId),
    currentTarget: (personId, query) => service.currentTarget(personId, query),
    routes: {
      ...timesheetRoutes({
        timesheets: service,
        activeContexts: activeContexts({ attribution, deviceOwned: deps.deviceOwned }),
      }),
      workCalendar: workCalendarRoutes(deps.calendar),
    },
  };
};
