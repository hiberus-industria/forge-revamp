// Módulo pricing para los tests: con Postgres real y fuentes (models.dev, BCE) leídas de los
// fixtures de las ACL, o con las que pase el test.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { translateEcb } from "../../src/integrations/ecb/translator.ts";
import { translateModelsDev } from "../../src/integrations/modelsdev/translator.ts";
import {
  type AliasUses,
  type ClosedPeriods,
  createPricingModule,
  type FxSource,
  type PriceCatalogSource,
  type PricingModule,
  type UnvaluedUses,
} from "../../src/modules/pricing/index.ts";
import type { AuditRecorder } from "../../src/shared/audit/index.ts";
import type { Database } from "../../src/shared/db/client.ts";
import { type Clock, systemClock } from "../../src/shared/kernel/index.ts";
import { postgresSweepRecorder } from "../../src/shared/sweeps/postgres.ts";

const INTEGRATIONS = join(import.meta.dirname, "../../src/integrations");

export const readFixture = (path: string): string => readFileSync(join(INTEGRATIONS, path), "utf8");

/** models.dev con el `api.json` recortado de `integrations/modelsdev/__fixtures__`. */
export const fixtureCatalog = (body?: unknown): PriceCatalogSource => ({
  fetch: async () =>
    translateModelsDev(body ?? JSON.parse(readFixture("modelsdev/__fixtures__/api.json"))),
});

/** BCE con los ficheros de `integrations/ecb/__fixtures__` (el histórico es el de 90 días). */
export const fixtureFx = (calls: string[] = []): FxSource => ({
  fetch: async (range) => {
    calls.push(range);
    return translateEcb(readFixture("ecb/__fixtures__/eurofxref-hist-90d.xml"));
  },
});

export const testPricingModule = (deps: {
  db: Database;
  audit: AuditRecorder;
  clock?: Clock;
  catalog?: PriceCatalogSource;
  fx?: FxSource;
  oldest?: () => Promise<Date | null>;
  closedPeriods?: ClosedPeriods;
  unvalued?: UnvaluedUses;
  aliasUses?: AliasUses;
}): PricingModule => {
  const clock = deps.clock ?? systemClock;
  return createPricingModule({
    db: deps.db,
    audit: deps.audit,
    clock,
    sweeps: postgresSweepRecorder(deps.db, clock),
    catalog: deps.catalog ?? fixtureCatalog(),
    fx: deps.fx ?? fixtureFx(),
    usage: { oldestOccurredAt: deps.oldest ?? (async () => null) },
    closedPeriods: deps.closedPeriods ?? { isClosed: async () => false },
    unvalued: deps.unvalued ?? { countByAlias: async () => new Map() },
    aliasUses: deps.aliasUses ?? { mainSubscription: async () => null },
  });
};
