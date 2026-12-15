// API pública del módulo timesheets (03): «Horas» (D62), el calendario laboral en la API (D108) y
// el contexto activo de la persona (`forge use`).
import type { Database } from "../../shared/db/client.ts";
import { withExclusiveLock } from "../../shared/db/locks.ts";
import type { Clock, Period, WorkCalendar } from "../../shared/kernel/index.ts";
import {
  type AttributionCommands,
  attributionFingerprint,
  type PersonDay,
} from "../attribution/index.ts";
import type { CatalogDirectory } from "../catalog/index.ts";
import type { UsageReads } from "../usage/index.ts";
import type { EventCosts } from "../valuation/index.ts";
import { timesheetRoutes, workCalendarRoutes } from "./adapters/in/http.ts";
import { postgresTimesheetRepository } from "./adapters/out/postgres-timesheet-repository.ts";
import { activeContexts } from "./application/active-context.ts";
import type { PersonId } from "./application/ports.ts";
import { timesheets } from "./application/timesheets.ts";

export type {
  DaySummary,
  DayView,
  TimesheetError,
} from "./application/timesheets.ts";

export interface TimesheetsModule {
  /** Rehace las líneas de los días cuya imputación cambió (`attribution.daysChanged`). */
  refreshDays(days: readonly PersonDay[]): Promise<void>;
  /** Días pasados con actividad sin confirmar (contador «Horas» del menú). */
  unconfirmedDays(personId: PersonId): Promise<number>;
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
  clock: Clock;
  /** Si el dispositivo es de la persona y sigue activo (identity). */
  deviceOwned: (personId: PersonId, deviceId: string) => Promise<boolean>;
}): TimesheetsModule => {
  const attribution: AttributionCommands = {
    assign: (...a) => deps.attribution().assign(...a),
    unassign: (...a) => deps.attribution().unassign(...a),
    confirmDay: (...a) => deps.attribution().confirmDay(...a),
    reopenDay: (...a) => deps.attribution().reopenDay(...a),
    setActiveContext: (...a) => deps.attribution().setActiveContext(...a),
    clearActiveContext: (...a) => deps.attribution().clearActiveContext(...a),
    attributionsFor: (...a) => deps.attribution().attributionsFor(...a),
  };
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
  });
  return {
    refreshDays: (days) => service.refreshDays(days),
    unconfirmedDays: (personId) => service.unconfirmedDays(personId),
    routes: {
      ...timesheetRoutes({
        timesheets: service,
        activeContexts: activeContexts({ attribution, deviceOwned: deps.deviceOwned }),
      }),
      workCalendar: workCalendarRoutes(deps.calendar),
    },
  };
};
