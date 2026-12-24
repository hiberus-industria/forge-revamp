import { createHash } from "node:crypto";
import { and, asc, count, eq, gt, gte, inArray, lt, sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import {
  addDays,
  BUSINESS_TIME_ZONE,
  type Day,
  type Id,
  newId,
  type Period,
  periodOf,
  startOfDay,
} from "../../../../shared/kernel/index.ts";
import type { ChangeCursor, UsageReads, UsageRecord } from "../../application/changes.ts";
import type { ChannelRepository, UsageRepository, UsageWrite } from "../../application/ports.ts";
import type { ChannelMapping, SubscriptionId } from "../../domain/channel.ts";
import type {
  DeviceId,
  IncomingUsage,
  Measures,
  PersonId,
  StoredUsage,
} from "../../domain/usage-event.ts";
import { channelMappings, sessions, usageEvents } from "./schema.ts";

type EventRow = typeof usageEvents.$inferSelect;
type SessionRow = typeof sessions.$inferSelect;

/** Número → `numeric` sin redondear (lo que reporta el harness). */
const decimal = (n: number | null): string | null => (n === null ? null : String(n));
const number = (s: string | null): number | null => (s === null ? null : Number(s));

const measureColumns = (m: Measures) => ({
  modelRaw: m.modelRaw,
  tokInput: m.tokens.input,
  tokOutput: m.tokens.output,
  tokCacheRead: m.tokens.cacheRead,
  tokCacheWrite5m: m.tokens.cacheWrite5m,
  tokCacheWrite1h: m.tokens.cacheWrite1h,
  tokReasoning: m.tokens.reasoning,
  reportedCostUsd: decimal(m.reportedCostUsd),
  reportedCredits: decimal(m.reportedCredits),
  speed: m.speed,
  durationMs: m.durationMs,
  initiator: m.initiator,
  effort: m.effort,
  contextLimit: m.contextLimit,
  estimated: m.estimated,
});

const toStored = (row: EventRow, session: SessionRow): StoredUsage => ({
  id: row.id as Id<"UsageEvent">,
  eventId: row.eventId,
  personId: row.personId as PersonId,
  parserRev: row.parserRev,
  identity: {
    occurredAt: row.occurredAt,
    deviceId: row.deviceId as DeviceId,
    toolKind: row.toolKind,
    session: { externalId: session.externalId, parentExternalId: session.parentExternalId },
    context: {
      repo: row.ctxRepo,
      branch: row.ctxBranch,
      path: row.ctxPath,
      pathKind: row.ctxPathKind as StoredUsage["identity"]["context"]["pathKind"],
    },
    providerRaw: row.providerRaw,
  },
  measures: {
    modelRaw: row.modelRaw,
    tokens: {
      input: row.tokInput,
      output: row.tokOutput,
      cacheRead: row.tokCacheRead,
      cacheWrite5m: row.tokCacheWrite5m,
      cacheWrite1h: row.tokCacheWrite1h,
      reasoning: row.tokReasoning,
    },
    reportedCostUsd: number(row.reportedCostUsd),
    reportedCredits: number(row.reportedCredits),
    speed: row.speed as Measures["speed"],
    durationMs: row.durationMs,
    // Una fila antigua puede llevar `user` hasta P4.7: solo se ve en el «antes» de la auditoría.
    initiator: row.initiator as Measures["initiator"],
    effort: row.effort as Measures["effort"],
    contextLimit: row.contextLimit,
    estimated: row.estimated,
  },
});

const sessionKey = (deviceId: string, toolKind: string, externalId: string): string =>
  JSON.stringify([deviceId, toolKind, externalId]);

/** Una fila por sesión del lote, con el intervalo de sus consumos. */
const sessionsOf = (inserts: readonly IncomingUsage[]) => {
  const byKey = new Map<string, typeof sessions.$inferInsert>();
  for (const { identity } of inserts) {
    const key = sessionKey(identity.deviceId, identity.toolKind, identity.session.externalId);
    const at = identity.occurredAt;
    const current = byKey.get(key);
    byKey.set(key, {
      id: current?.id ?? newId<"Session">(),
      deviceId: identity.deviceId,
      toolKind: identity.toolKind,
      externalId: identity.session.externalId,
      parentExternalId: current?.parentExternalId ?? identity.session.parentExternalId,
      startedAt: current && current.startedAt < at ? current.startedAt : at,
      lastEventAt: current && current.lastEventAt > at ? current.lastEventAt : at,
    });
  }
  return [...byKey.values()];
};

export const postgresUsageRepository = (db: Database): UsageRepository => ({
  async oldestOccurredAt() {
    const [row] = await db
      .select({ oldest: sql<Date | null>`min(${usageEvents.occurredAt})` })
      .from(usageEvents);
    return row?.oldest ? new Date(row.oldest) : null;
  },

  async findByEventIds(eventIds) {
    if (!eventIds.length) return new Map();
    const rows = await db
      .select()
      .from(usageEvents)
      .innerJoin(sessions, eq(sessions.id, usageEvents.sessionId))
      .where(inArray(usageEvents.eventId, [...eventIds]));
    return new Map(rows.map((r) => [r.usage_events.eventId, toStored(r.usage_events, r.sessions)]));
  },

  async save({ personId, ingestedAt, inserts, replacements }: UsageWrite) {
    return db.transaction(async (tx) => {
      const raced = new Set<string>();
      if (inserts.length) {
        const saved = await tx
          .insert(sessions)
          .values(sessionsOf(inserts))
          .onConflictDoUpdate({
            target: [sessions.deviceId, sessions.toolKind, sessions.externalId],
            set: {
              parentExternalId: sql`coalesce(${sessions.parentExternalId}, excluded.parent_external_id)`,
              startedAt: sql`least(${sessions.startedAt}, excluded.started_at)`,
              lastEventAt: sql`greatest(${sessions.lastEventAt}, excluded.last_event_at)`,
            },
          })
          .returning();
        const sessionIds = new Map(
          saved.map((s) => [sessionKey(s.deviceId, s.toolKind, s.externalId), s.id]),
        );
        const rows = inserts.map((u) => {
          const { identity } = u;
          const sessionId = sessionIds.get(
            sessionKey(identity.deviceId, identity.toolKind, identity.session.externalId),
          );
          if (!sessionId) throw new Error(`Sin sesión para ${u.eventId}`);
          return {
            id: newId<"UsageEvent">(),
            eventId: u.eventId,
            personId,
            deviceId: identity.deviceId,
            sessionId,
            toolKind: identity.toolKind,
            toolVersion: u.toolVersion,
            providerRaw: identity.providerRaw,
            occurredAt: identity.occurredAt,
            period: periodOf(identity.occurredAt),
            ctxRepo: identity.context.repo,
            ctxBranch: identity.context.branch,
            ctxPath: identity.context.path,
            ctxPathKind: identity.context.pathKind,
            parserRev: u.parserRev,
            ingestedAt,
            ...measureColumns(u.measures),
          };
        });
        const inserted = await tx
          .insert(usageEvents)
          .values(rows)
          .onConflictDoNothing({ target: usageEvents.eventId })
          .returning({ eventId: usageEvents.eventId });
        const done = new Set(inserted.map((r) => r.eventId));
        for (const r of rows) if (!done.has(r.eventId)) raced.add(r.eventId);
      }
      for (const r of replacements) {
        await tx
          .update(usageEvents)
          .set({
            ...measureColumns(r.measures),
            parserRev: r.parserRev,
            measuresReplacedAt: ingestedAt,
            changeXid: sql`pg_current_xact_id()`,
          })
          // Si otra petición ya subió más la revisión, gana la suya.
          .where(and(eq(usageEvents.id, r.existing.id), lt(usageEvents.parserRev, r.parserRev)));
      }
      return { raced };
    });
  },
});

export const postgresChannelRepository = (db: Database): ChannelRepository => ({
  async all(): Promise<ChannelMapping[]> {
    // Con orden fijo: la lista se publica en `GET /v1/ingest/channels`.
    const rows = await db
      .select()
      .from(channelMappings)
      .orderBy(channelMappings.toolKind, channelMappings.providerRaw);
    return rows.map((r) => ({ ...r, subscriptionId: r.subscriptionId as SubscriptionId }));
  },
});

const toRecord = (row: EventRow): UsageRecord => ({
  id: row.id as Id<"UsageEvent">,
  personId: row.personId as PersonId,
  deviceId: row.deviceId as DeviceId,
  toolKind: row.toolKind,
  providerRaw: row.providerRaw,
  modelRaw: row.modelRaw,
  occurredAt: row.occurredAt,
  period: row.period as Period,
  tokens: {
    input: row.tokInput,
    output: row.tokOutput,
    cacheRead: row.tokCacheRead,
    cacheWrite5m: row.tokCacheWrite5m,
    cacheWrite1h: row.tokCacheWrite1h,
    reasoning: row.tokReasoning,
  },
  reportedCostUsd: row.reportedCostUsd,
  reportedCredits: row.reportedCredits,
  speed: row.speed as UsageRecord["speed"],
  ctxRepo: row.ctxRepo,
  ctxBranch: row.ctxBranch,
  ctxPath: row.ctxPath,
});

export const postgresUsageReads = (db: Database): UsageReads => ({
  async changedAfter(after, limit) {
    const rows = await db
      .select()
      .from(usageEvents)
      .where(
        and(
          after
            ? sql`(${usageEvents.changeXid}, ${usageEvents.id}) > (${after.xid}::xid8, ${after.id}::uuid)`
            : undefined,
          // Solo transacciones terminadas: todo id por debajo del xmin ya confirmó o abortó.
          sql`${usageEvents.changeXid} < pg_snapshot_xmin(pg_current_snapshot())`,
        ),
      )
      .orderBy(asc(usageEvents.changeXid), asc(usageEvents.id))
      .limit(limit);
    const last = rows.at(-1);
    const next: ChangeCursor | null = last
      ? { xid: last.changeXid, id: last.id as Id<"UsageEvent"> }
      : after;
    return { items: rows.map(toRecord), next };
  },

  async byIds(ids) {
    if (ids.length === 0) return [];
    const rows = await db
      .select()
      .from(usageEvents)
      .where(inArray(usageEvents.id, [...ids]));
    return rows.map(toRecord);
  },

  async inPeriod(period, afterId, limit) {
    const rows = await db
      .select()
      .from(usageEvents)
      .where(and(eq(usageEvents.period, period), afterId ? gt(usageEvents.id, afterId) : undefined))
      .orderBy(asc(usageEvents.id))
      .limit(limit);
    return rows.map(toRecord);
  },

  async onBranches(repos, branches) {
    if (repos.length === 0 || branches?.length === 0) return [];
    const rows = await db
      .select({ id: usageEvents.id, branch: usageEvents.ctxBranch })
      .from(usageEvents)
      .where(
        and(
          inArray(usageEvents.ctxRepo, [...repos]),
          branches ? inArray(usageEvents.ctxBranch, [...branches]) : undefined,
        ),
      );
    return rows.map((r) => ({ id: r.id as Id<"UsageEvent">, branch: r.branch }));
  },

  async idsOnDay(personId, day) {
    const rows = await db
      .select({ id: usageEvents.id })
      .from(usageEvents)
      .where(
        and(
          eq(usageEvents.personId, personId),
          sql`(${usageEvents.occurredAt} AT TIME ZONE ${BUSINESS_TIME_ZONE})::date = ${day}::date`,
        ),
      );
    return rows.map((r) => r.id as Id<"UsageEvent">);
  },

  async between(personId, from, to) {
    const rows = await db
      .select()
      .from(usageEvents)
      .where(
        and(
          eq(usageEvents.personId, personId),
          gte(usageEvents.occurredAt, from),
          lt(usageEvents.occurredAt, to),
        ),
      )
      .orderBy(asc(usageEvents.occurredAt), asc(usageEvents.id));
    return rows.map(toRecord);
  },

  async activeDays(personId, from, to) {
    const rows = await db
      .select({
        day: sql<string>`(${usageEvents.occurredAt} AT TIME ZONE ${sql.raw(`'${BUSINESS_TIME_ZONE}'`)})::date::text`,
        uses: count(),
      })
      .from(usageEvents)
      .where(
        and(
          eq(usageEvents.personId, personId),
          gte(usageEvents.occurredAt, startOfDay(from)),
          lt(usageEvents.occurredAt, startOfDay(addDays(to, 1))),
        ),
      )
      .groupBy(sql`1`)
      .orderBy(sql`1`);
    return rows.map((r) => ({ day: r.day as Day, uses: r.uses }));
  },
});

/** Huella de `channel_mappings` (D117): si cambia, la valoración revalora los meses abiertos. */
export const channelsFingerprint = (mappings: readonly ChannelMapping[]): string =>
  createHash("sha256")
    .update(
      mappings
        .map((m) => `${m.toolKind},${m.providerRaw},${m.subscriptionId}`)
        .sort()
        .join(";"),
    )
    .digest("hex");
