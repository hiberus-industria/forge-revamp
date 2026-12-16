// forge-api para los tests de integración: el mismo cableado que `start-api.ts` (`composeApi`)
// sobre la base del fichero, con fuentes de fixtures, tokens de prueba y las señales al worker
// registradas en vez de encoladas.

import {
  type ApiPorts,
  type ApiSignals,
  type ComposedApi,
  composeApi,
} from "../../src/main/compose-api.ts";
import type { RecomputeScope } from "../../src/modules/attribution/index.ts";
import type { CodeHostSignal } from "../../src/modules/catalog/index.ts";
import type { PersonDayRef } from "../../src/modules/timesheets/index.ts";
import { loadWorkCalendar } from "../../src/shared/config/work-calendar.ts";
import { createDatabase, type Database } from "../../src/shared/db/client.ts";
import { systemClock } from "../../src/shared/kernel/index.ts";
import { createLogger } from "../../src/shared/logging/logger.ts";
import { emptyDistributionModule } from "./fake-release.ts";
import { TEST_ISSUER, type TestTokens, testTokens } from "./jwt.ts";
import type { TestDb } from "./postgres.ts";
import { fixtureCatalog, fixtureFx } from "./pricing.ts";
import { settledUsageHistory } from "./usage.ts";

/** Lo que forge-api pidió al worker durante el test. */
export interface RecordedSignals {
  catalogSyncs: number;
  usageChanges: number;
  readonly recomputes: RecomputeScope[];
  readonly exports: PersonDayRef[];
  readonly pendingExports: (string | undefined)[];
  readonly codeHostSignals: CodeHostSignal[];
}

export type TestAppOptions = Partial<
  Pick<
    ApiPorts,
    | "clock"
    | "calendar"
    | "spa"
    | "minCliVersion"
    | "launch"
    | "priceCatalog"
    | "fx"
    | "tracker"
    | "githubWebhookSecret"
    | "distribution"
    | "usageHistory"
  >
> & {
  /** Sustituye señales concretas (se siguen registrando las demás). */
  readonly signals?: Partial<ApiSignals>;
  /** Reutiliza los tokens de otra app del mismo fichero. */
  readonly tokens?: TestTokens;
};

export interface TestApp extends ComposedApi {
  readonly db: Database;
  readonly tokens: TestTokens;
  readonly signals: RecordedSignals;
  /** Petición con el token dado (o sin token) y cuerpo JSON. */
  call(token: string | null, method: string, path: string, body?: unknown): Promise<Response>;
}

/** El calendario laboral de producción (`server/config`). */
const productionCalendar = () => {
  const calendar = loadWorkCalendar();
  if (!calendar.ok) throw new Error(calendar.error.issues.join("\n"));
  return calendar.value;
};

export const buildTestApp = async (testDb: TestDb, opts: TestAppOptions = {}): Promise<TestApp> => {
  const db = createDatabase(testDb.pool);
  const tokens = opts.tokens ?? (await testTokens());
  const calendar = opts.calendar ?? productionCalendar();
  const recorded: RecordedSignals = {
    catalogSyncs: 0,
    usageChanges: 0,
    recomputes: [],
    exports: [],
    pendingExports: [],
    codeHostSignals: [],
  };
  const signals: ApiSignals = {
    catalogSync: async () => {
      recorded.catalogSyncs++;
      await opts.signals?.catalogSync?.();
    },
    recompute: async (scope) => {
      recorded.recomputes.push(scope);
      await opts.signals?.recompute?.(scope);
    },
    usageChanged: () => {
      recorded.usageChanges++;
      opts.signals?.usageChanged?.();
    },
    exportRequested: (ref) => {
      recorded.exports.push(ref);
      opts.signals?.exportRequested?.(ref);
    },
    pendingExports: (personId) => {
      recorded.pendingExports.push(personId);
      opts.signals?.pendingExports?.(personId);
    },
    codeHostSignal: async (signal) => {
      recorded.codeHostSignals.push(signal);
      return opts.signals?.codeHostSignal ? opts.signals.codeHostSignal(signal) : true;
    },
  };
  const composed = composeApi({
    db,
    clock: opts.clock ?? systemClock,
    calendar,
    logger: createLogger("forge-api", "silent"),
    identityProvider: tokens.identityProvider,
    cliConfig: { issuer: TEST_ISSUER, clientId: "forge-cli" },
    webConfig: { issuer: TEST_ISSUER, clientId: "forge-web" },
    spa: opts.spa ?? null,
    minCliVersion: opts.minCliVersion ?? "0.0.0",
    launch: opts.launch ?? null,
    usageHistory: opts.usageHistory ?? settledUsageHistory(db),
    priceCatalog: opts.priceCatalog ?? fixtureCatalog(),
    fx: opts.fx ?? fixtureFx(),
    tracker: opts.tracker ?? null,
    githubWebhookSecret: opts.githubWebhookSecret ?? null,
    distribution: opts.distribution ?? emptyDistributionModule(),
    signals,
  });
  return {
    ...composed,
    db,
    tokens,
    signals: recorded,
    call: async (token, method, path, body) =>
      composed.app.request(path, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "Content-Type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
  };
};
