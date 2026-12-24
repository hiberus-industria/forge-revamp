// «Horas» e imputación para los tests, con Postgres real: el mismo cableado que forge-api (P2.4a1).
import {
  type AttributionModule,
  createAttributionModule,
} from "../../src/modules/attribution/index.ts";
import { createCatalogDirectory, createCatalogLookups } from "../../src/modules/catalog/index.ts";
import { createPeriodsModule } from "../../src/modules/periods/index.ts";
import {
  createTimesheetsModule,
  type ExportKeys,
  type PersonDayRef,
  type TimeEntrySink,
  type TimesheetsModule,
} from "../../src/modules/timesheets/index.ts";
import { createEventCosts } from "../../src/modules/valuation/index.ts";
import type { AuditRecorder } from "../../src/shared/audit/index.ts";
import { loadWorkCalendar } from "../../src/shared/config/work-calendar.ts";
import type { Database } from "../../src/shared/db/client.ts";
import { type Clock, systemClock } from "../../src/shared/kernel/index.ts";
import { postgresSweepRecorder } from "../../src/shared/sweeps/postgres.ts";
import { settledUsageHistory } from "./usage.ts";

export const testTimesheetsModule = (deps: {
  db: Database;
  audit: AuditRecorder;
  clock?: Clock;
  deviceOwned?: (personId: string, deviceId: string) => Promise<boolean>;
  /** Días cuyo envío pidió confirmar (en producción, la cola `timesheets.export`). */
  exportRequested?: (ref: PersonDayRef) => void;
  sink?: TimeEntrySink;
  keys?: ExportKeys;
}): { timesheets: TimesheetsModule; attribution: AttributionModule } => {
  const clock = deps.clock ?? systemClock;
  const calendar = loadWorkCalendar();
  if (!calendar.ok) throw new Error(calendar.error.issues.join("\n"));
  const usage = settledUsageHistory(deps.db);
  const periods = createPeriodsModule({ db: deps.db });
  const timesheets = createTimesheetsModule({
    db: deps.db,
    usage,
    attribution: () => attribution,
    catalog: createCatalogDirectory(deps.db),
    costs: createEventCosts(deps.db),
    periods,
    calendar: calendar.value,
    audit: deps.audit,
    clock,
    deviceOwned: deps.deviceOwned ?? (async () => true),
    exportRequested: deps.exportRequested ?? (() => {}),
    ...(deps.sink ? { sink: deps.sink } : {}),
    ...(deps.keys ? { keys: deps.keys } : {}),
  });
  const attribution: AttributionModule = createAttributionModule({
    db: deps.db,
    usage,
    catalog: createCatalogLookups(deps.db),
    periods,
    audit: deps.audit,
    sweeps: postgresSweepRecorder(deps.db, clock),
    clock,
    daysChanged: (days) => timesheets.refreshDays(days),
  });
  return { timesheets, attribution };
};
