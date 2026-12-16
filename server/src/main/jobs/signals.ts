// Las señales de forge-api al worker (`ApiSignals`) como trabajos de pg-boss.
import type { PgBoss } from "pg-boss";
import type { Logger } from "../../shared/logging/logger.ts";
import type { ApiSignals } from "../compose-api.ts";
import { requestRecompute, wakeAttribution } from "./attribution.ts";
import { enqueueCodeHostSignal, requestCatalogSync } from "./catalog.ts";
import { requestExport, requestPendingExports } from "./timesheets.ts";
import { wakeValuation } from "./valuation.ts";

export const pgBossSignals = (boss: PgBoss, logger: Logger): ApiSignals => {
  const valuation = wakeValuation(boss, logger);
  const attribution = wakeAttribution(boss, logger);
  return {
    catalogSync: requestCatalogSync(boss, logger),
    recompute: requestRecompute(boss, logger),
    usageChanged: () => {
      valuation();
      attribution();
    },
    exportRequested: requestExport(boss, logger),
    pendingExports: requestPendingExports(boss, logger),
    codeHostSignal: enqueueCodeHostSignal(boss, logger),
  };
};
