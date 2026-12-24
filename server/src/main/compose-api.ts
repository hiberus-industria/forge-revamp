// Cableado de forge-api: módulos y rutas a partir de sus puertos. Lo usan `start-api.ts` (con
// Postgres, pg-boss y las integraciones reales) y los tests de integración (`buildTestApp`, con
// fuentes de fixtures y señales registradas), para que ambos monten lo mismo.
import type { Hono } from "hono";
import { githubWebhookRoutes } from "../integrations/github/webhook.ts";
import {
  type AttributionModule,
  createAttributionModule,
  type RecomputeScope,
} from "../modules/attribution/index.ts";
import {
  type CatalogModule,
  type CodeHostSignal,
  createCatalogDirectory,
  createCatalogLookups,
  createCatalogModule,
} from "../modules/catalog/index.ts";
import type { DistributionModule } from "../modules/distribution/index.ts";
import {
  createIdentityModule,
  type IdentityModule,
  type IdentityProvider,
  type TrackerAccounts,
} from "../modules/identity/index.ts";
import { createPeriodsModule } from "../modules/periods/index.ts";
import {
  createPricingModule,
  type FxSource,
  type PriceCatalogSource,
  type PricingModule,
} from "../modules/pricing/index.ts";
import { createReportingModule, type ReportingModule } from "../modules/reporting/index.ts";
import {
  createTimesheetsModule,
  type PersonDayRef,
  type TimesheetsModule,
} from "../modules/timesheets/index.ts";
import { createUsageModule, type UsageHistory, type UsageModule } from "../modules/usage/index.ts";
import {
  type CloseWarning,
  createEventCosts,
  createPeriodClose,
  createValuationReads,
  type PeriodClose,
} from "../modules/valuation/index.ts";
import { postgresAuditRecorder } from "../shared/audit/postgres.ts";
import type { KeyRing } from "../shared/crypto/key-ring.ts";
import type { Database } from "../shared/db/client.ts";
import type { RequestVariables } from "../shared/http/request-context.ts";
import type { SpaBundle } from "../shared/http/spa.ts";
import { type Clock, periodOf, type WorkCalendar } from "../shared/kernel/index.ts";
import type { Logger } from "../shared/logging/logger.ts";
import { postgresSweepRecorder } from "../shared/sweeps/postgres.ts";
import { buildApp, type OidcClientConfig } from "./app.ts";
import { KNOWN_TOOLS, SWEEP_RULES } from "./health.ts";

/** Lo que forge-api encola para el worker (pg-boss en producción). */
export interface ApiSignals {
  /** Sincronizar el catálogo (gestor de tareas y GitHub). */
  readonly catalogSync: () => Promise<void>;
  /** Rehacer la imputación de un ámbito (partidas archivadas, ramas…). */
  readonly recompute: (scope: RecomputeScope) => Promise<void>;
  /** Llegaron usos: despertar la valoración y la imputación. */
  readonly usageChanged: () => void;
  /** Enviar a Redmine un día confirmado (D160). */
  readonly exportRequested: (ref: PersonDayRef) => void;
  /** Enviar los días que esperaban una clave válida (D160). */
  readonly pendingExports: (personId?: string) => void;
  /** Releer lo que avisa un webhook de GitHub; `false` si no se pudo encolar. */
  readonly codeHostSignal: (signal: CodeHostSignal) => Promise<boolean>;
}

export interface ApiPorts {
  readonly db: Database;
  readonly clock: Clock;
  readonly calendar: WorkCalendar;
  readonly logger: Logger;
  readonly identityProvider: IdentityProvider;
  readonly cliConfig: OidcClientConfig;
  readonly webConfig: OidcClientConfig;
  readonly spa: SpaBundle | null;
  readonly minCliVersion: string;
  /** Fecha de lanzamiento (`FORGE_LAUNCH_DATE`); nula, sin corte (D179, D192, D214). */
  readonly launch: Date | null;
  /** Historial de usos que leen imputación y «Horas». */
  readonly usageHistory: UsageHistory;
  readonly priceCatalog: PriceCatalogSource;
  readonly fx: FxSource;
  /** Redmine (anillo de claves y cuentas); nulo sin Redmine. */
  readonly tracker: { readonly ring: KeyRing; readonly accounts: TrackerAccounts } | null;
  /** Secreto del webhook de GitHub; nulo sin webhooks. */
  readonly githubWebhookSecret: string | null;
  readonly distribution: DistributionModule;
  readonly signals: ApiSignals;
}

export interface ApiModules {
  readonly identity: IdentityModule;
  readonly usage: UsageModule;
  readonly pricing: PricingModule;
  readonly catalog: CatalogModule;
  readonly reporting: ReportingModule;
  readonly timesheets: TimesheetsModule;
  readonly attribution: AttributionModule;
  readonly periodClose: PeriodClose;
}

export interface ComposedApi {
  readonly app: Hono<{ Variables: RequestVariables }>;
  readonly modules: ApiModules;
}

export const composeApi = (ports: ApiPorts): ComposedApi => {
  const { db, clock, calendar, logger, signals } = ports;
  const audit = postgresAuditRecorder(db, clock);
  const sweeps = postgresSweepRecorder(db, clock);
  const periods = createPeriodsModule({ db });
  const catalog = createCatalogModule({
    db,
    audit,
    clock,
    sweeps,
    requestSync: signals.catalogSync,
    // Archivar o recuperar un proyecto cambia qué partidas admiten imputación (D147).
    chargeCodesChanged: (ids) => signals.recompute({ kind: "charge_codes", ids }),
  });
  const valuationReads = createValuationReads(db);
  const pricing = createPricingModule({
    db,
    audit,
    clock,
    sweeps,
    catalog: ports.priceCatalog,
    fx: ports.fx,
    // `usage` se crea después (necesita identity, que necesita pricing): se lee al llamar.
    usage: { oldestOccurredAt: () => usage.oldestOccurredAt() },
    closedPeriods: periods,
    unvalued: valuationReads,
    aliasUses: valuationReads,
  });
  const tracker = ports.tracker;
  const identity = createIdentityModule({
    db,
    audit,
    clock,
    calendar,
    minCliVersion: ports.minCliVersion,
    knownTools: KNOWN_TOOLS,
    // reporting se crea después (necesita identity): se lee al llamar.
    serverProblems: () => reporting.health.serverProblems(),
    catalogPending: async () =>
      (await pricing.pendingAliases()) + (await catalog.undecidedProjects()),
    // timesheets se crea después (necesita identity): se lee al llamar.
    unconfirmedDays: (personId) => timesheets.unconfirmedDays(personId),
    ...(tracker
      ? {
          tracker: {
            ring: tracker.ring,
            accounts: tracker.accounts,
            // Una clave nueva puede ver proyectos que nadie veía: se sincroniza ya. Y se envían
            // las horas que esperaban una clave válida (D160).
            onSaved: (personId) => {
              void signals.catalogSync();
              signals.pendingExports(personId);
            },
            // timesheets se crea después: se lee al llamar.
            hasSentEntries: (personId) => timesheets.hasSentEntries(personId),
            lastExportAt: (personId) => timesheets.lastSentAt(personId),
            onUnreadable: (personId, reason) =>
              logger.error({ personId, reason }, "redmine key cannot be decrypted"),
          },
        }
      : {}),
    identityProvider: ports.identityProvider,
  });
  const usage = createUsageModule({
    db,
    devices: identity.devices,
    audit,
    clock,
    launch: ports.launch,
    changed: signals.usageChanged,
  });
  // «Horas» (P2.4a1): la imputación rehace las líneas de los días que cambia; timesheets confirma,
  // reabre y asigna con la imputación. Se crean en ese orden y se leen al llamar.
  const usageHistory = ports.usageHistory;
  const timesheets = createTimesheetsModule({
    db,
    usage: usageHistory,
    attribution: () => attribution,
    catalog: createCatalogDirectory(db),
    costs: createEventCosts(db),
    periods,
    calendar,
    audit,
    clock,
    deviceOwned: async (personId, deviceId) =>
      (await identity.devices.activeIdsOf(personId, [deviceId as never])).has(deviceId as never),
    // Confirmar encola el envío; lo hace el worker (D160).
    exportRequested: signals.exportRequested,
  });
  const attribution = createAttributionModule({
    db,
    usage: usageHistory,
    catalog: createCatalogLookups(db),
    periods,
    audit,
    sweeps,
    clock,
    daysChanged: (days) => timesheets.refreshDays(days),
  });
  const reporting = createReportingModule({
    db,
    calendar,
    clock,
    personExists: identity.personExists,
    pendingDays: (personId) => timesheets.pendingDays(personId),
    targetOf: (personId, query) => timesheets.currentTarget(personId, query),
    team: () => identity.team.report(),
    sweepRules: SWEEP_RULES,
    launch: ports.launch,
    closedPeriods: () => periods.closedPeriods(),
  });
  // Cierre de mes (P3.3a): avisos de dispositivos sin conexión y de herramientas sin telemetría o
  // con llamadas que faltan (D55, D104).
  const periodClose = createPeriodClose({
    db,
    periods,
    audit,
    calendar,
    clock,
    launch: ports.launch ? periodOf(ports.launch) : null,
    warnings: async (before) => {
      const team = await identity.team.report();
      const offline: CloseWarning[] = team.devices.flatMap((d) =>
        d.problems.flatMap((p) =>
          p.kind === "offline" && p.since < before
            ? [
                {
                  kind: "offline" as const,
                  personId: d.personId,
                  personName: d.personName,
                  deviceLabel: d.label,
                  toolKind: null,
                  since: p.since,
                },
              ]
            : [],
        ),
      );
      const tools: CloseWarning[] = team.tools.flatMap(({ state, problem, toolKind, affected }) =>
        state === "ok" || !problem
          ? []
          : affected
              .filter((d) => d.since < before)
              .map((d) => ({
                kind: state,
                personId: d.personId,
                personName: d.personName,
                deviceLabel: d.deviceLabel,
                toolKind,
                since: d.since,
              })),
      );
      return [...offline, ...tools];
    },
  });
  const githubWebhooks = ports.githubWebhookSecret
    ? githubWebhookRoutes({
        secret: ports.githubWebhookSecret,
        clock,
        record: catalog.code.recordDelivery,
        forget: catalog.code.forgetDelivery,
        enqueue: signals.codeHostSignal,
      })
    : null;
  const app = buildApp({
    logger,
    githubWebhooks,
    cliConfig: ports.cliConfig,
    webConfig: ports.webConfig,
    spa: ports.spa,
    identity,
    usage,
    pricing,
    catalog,
    reporting,
    timesheets,
    periods: periodClose.routes,
    distribution: ports.distribution,
  });
  return {
    app,
    modules: {
      identity,
      usage,
      pricing,
      catalog,
      reporting,
      timesheets,
      attribution,
      periodClose: periodClose.service,
    },
  };
};
