import { Hono } from "hono";
import type { RequestVariables } from "../../../../shared/http/request-context.ts";
import { resyncView } from "../../../identity/index.ts";
import type { Health, HealthReport } from "../../application/health.ts";

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

const healthView = ({ generatedAt, team, chargeCodeIssues, server, counter }: HealthReport) => ({
  generatedAt: generatedAt.toISOString(),
  counter,
  tools: team.tools.map((t) => ({
    toolKind: t.toolKind,
    version: t.version,
    state: t.state,
    reason: t.reason,
    devices: t.devices,
    malformed: t.malformed,
    affected: t.affected.map((d) => ({
      deviceId: d.deviceId,
      deviceLabel: d.deviceLabel,
      personName: d.personName,
      since: d.since.toISOString(),
      diaryDaysLeft: d.diaryDaysLeft,
    })),
  })),
  resyncs: team.resyncs.map(resyncView),
  rereadableTools: team.rereadable,
  minCliVersion: team.minCliVersion,
  devices: team.devices.map((d) => ({
    id: d.deviceId,
    label: d.label,
    os: d.os,
    personName: d.personName,
    lastSeenAt: iso(d.lastSeenAt),
    problems: d.problems.map((p) =>
      p.kind === "offline" ? { kind: p.kind, since: p.since.toISOString() } : p,
    ),
  })),
  chargeCodeIssues,
  server: {
    sweeps: server.sweeps.map((s) => ({
      job: s.job,
      lastStartedAt: iso(s.run?.lastStartedAt ?? null),
      lastFinishedAt: iso(s.run?.lastFinishedAt ?? null),
      lastSucceededAt: iso(s.run?.lastSucceededAt ?? null),
      processed: s.run?.processed ?? 0,
      error: s.run?.error ?? null,
      late: s.late,
      lateAfterMinutes: s.lateAfterMinutes,
    })),
    failedJobs: server.failedJobs.map((j) => ({
      queue: j.queue,
      failedAt: j.failedAt.toISOString(),
      error: j.error,
    })),
    valuation: server.valuation,
    attribution: server.attribution,
    missingPriceProviders: server.missingPriceProviders,
    lastWebhookAt: iso(server.lastWebhookAt),
    missingCalendarYear: server.missingCalendarYear,
  },
});

/** `GET /v1/admin/health` (manager, D105). El rol lo exige `requireManager` al montarla. */
export const healthRoutes = (health: Health): Hono<{ Variables: RequestVariables }> =>
  new Hono<{ Variables: RequestVariables }>().get("/", async (c) =>
    c.json(healthView(await health.report())),
  );
