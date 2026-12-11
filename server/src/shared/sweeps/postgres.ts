import { eq } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import type { Clock } from "../kernel/index.ts";
import type { SweepRecorder } from "./index.ts";
import { sweepRuns } from "./schema.ts";

export const postgresSweepRecorder = (db: Database, clock: Clock): SweepRecorder => ({
  async started(job) {
    const at = clock.now();
    await db
      .insert(sweepRuns)
      .values({ job, lastStartedAt: at, lastFinishedAt: null, error: null, processed: 0 })
      .onConflictDoUpdate({
        target: sweepRuns.job,
        set: { lastStartedAt: at, lastFinishedAt: null, error: null, processed: 0 },
      });
  },
  async succeeded(job, { processed, configHash }) {
    const at = clock.now();
    await db
      .update(sweepRuns)
      .set({
        lastFinishedAt: at,
        lastSucceededAt: at,
        processed,
        error: null,
        ...(configHash === undefined ? {} : { configHash }),
      })
      .where(eq(sweepRuns.job, job));
  },
  async lastConfigHash(job) {
    const [row] = await db
      .select({ configHash: sweepRuns.configHash })
      .from(sweepRuns)
      .where(eq(sweepRuns.job, job));
    return row?.configHash ?? null;
  },
  async lastSucceededAt(job) {
    const [row] = await db
      .select({ at: sweepRuns.lastSucceededAt })
      .from(sweepRuns)
      .where(eq(sweepRuns.job, job));
    return row?.at ?? null;
  },
  async failed(job, error) {
    await db
      .update(sweepRuns)
      .set({ lastFinishedAt: clock.now(), error })
      .where(eq(sweepRuns.job, job));
  },
});
