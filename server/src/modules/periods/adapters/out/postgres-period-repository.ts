import { eq } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import type { Period } from "../../../../shared/kernel/index.ts";
import type { PeriodRepository } from "../../application/ports.ts";
import { periods } from "./schema.ts";

export const postgresPeriodRepository = (db: Database): PeriodRepository => ({
  async closed() {
    const rows = await db
      .select({ period: periods.period })
      .from(periods)
      .where(eq(periods.status, "closed"));
    return new Set(rows.map((r) => r.period as Period));
  },
});
