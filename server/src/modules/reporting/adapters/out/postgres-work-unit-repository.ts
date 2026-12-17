import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import {
  addDecimal,
  BUSINESS_TIME_ZONE,
  type Day,
  DECIMAL_ZERO,
  type Decimal,
  type Id,
  parseDecimal,
} from "../../../../shared/kernel/index.ts";
import type {
  ModelShare,
  UnitChangeRequest,
  UnitPlacement,
  UnitSession,
  WorkUnitRepository,
} from "../../application/ports.ts";
import type { WeekIssueFacts, WeekSession, WeekTurn } from "../../domain/reading-rules.ts";
import type { IssueSession } from "../../domain/week-issues.ts";
import type { WorkUnit } from "../../domain/work-units.ts";

const amount = (text: string | null): Decimal => {
  if (text === null) return DECIMAL_ZERO;
  const value = parseDecimal(text);
  if (!value) throw new Error(`Importe no válido en reporting: ${text}`);
  return value;
};

const num = (text: string | number | null): number | null => (text === null ? null : Number(text));

const date = (text: string | null): Date | null => (text === null ? null : new Date(text));

const uuids = (ids: readonly string[]): SQL =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

const at = (d: Date): SQL => sql`${d.toISOString()}::timestamptz`;

const personFilter = (personId: Id<"Person"> | null): SQL =>
  personId === null ? sql`` : sql`AND c.person_id = ${personId}`;

interface UnitRow {
  work_item_id: string;
  repository: string;
  number: number;
  title: string;
  type: string | null;
  state: string;
  state_reason: string | null;
  closed_at: string | null;
  charge_code_id: string | null;
  project_id: string | null;
  client_id: string | null;
  cost_eur: string;
  api_cost_eur: string;
  calls: number;
  first_use_at: string;
  last_use_at: string;
  sessions: number;
  persons: number;
  compactions: number;
  user_turns: number;
  has_initiator: boolean;
  cache_rate: string | null;
  subagent_cost_eur: string;
  peak_context_pct: string | null;
  high_context_sessions: number;
  effort_dominant: string | null;
  change_requests: number;
  merged_change_requests: number;
  closed_unmerged: number;
  branch_created_at: string | null;
  ready_at: string | null;
  first_review_at: string | null;
  merged_at: string | null;
  additions: number | null;
  deletions: number | null;
  changed_files: number | null;
  commits: number | null;
  review_rounds: number;
  ci_red: boolean;
  reopenings: number;
  forge_minutes: string | null;
  redmine_hours: string | null;
  estimated_hours: string | null;
}

const toUnit = (r: UnitRow): WorkUnit => ({
  workItemId: r.work_item_id,
  repository: r.repository,
  number: r.number,
  title: r.title,
  type: r.type,
  state: r.state,
  stateReason: r.state_reason,
  closedAt: date(r.closed_at),
  chargeCodeId: r.charge_code_id,
  projectId: r.project_id,
  clientId: r.client_id,
  costEur: amount(r.cost_eur),
  apiCostEur: amount(r.api_cost_eur),
  calls: r.calls,
  firstUseAt: new Date(r.first_use_at),
  lastUseAt: new Date(r.last_use_at),
  sessions: r.sessions,
  persons: r.persons,
  compactions: r.compactions,
  userTurns: r.user_turns,
  hasInitiator: r.has_initiator,
  cacheRate: num(r.cache_rate),
  subagentCostEur: amount(r.subagent_cost_eur),
  peakContextPct: num(r.peak_context_pct),
  highContextSessions: r.high_context_sessions,
  effortDominant: r.effort_dominant,
  changeRequests: r.change_requests,
  mergedChangeRequests: r.merged_change_requests,
  closedUnmerged: r.closed_unmerged,
  branchCreatedAt: date(r.branch_created_at),
  readyAt: date(r.ready_at),
  firstReviewAt: date(r.first_review_at),
  mergedAt: date(r.merged_at),
  additions: r.additions,
  deletions: r.deletions,
  changedFiles: r.changed_files,
  commits: r.commits,
  reviewRounds: r.review_rounds,
  ciRed: r.ci_red,
  reopenings: r.reopenings,
  forgeMinutes: num(r.forge_minutes),
  redmineHours: num(r.redmine_hours),
  estimatedHours: num(r.estimated_hours),
});

/**
 * Lecturas de la unidad de trabajo (P3.4a) sobre `mv_work_units`, `mv_session_stats` y
 * `mv_call_stats`, más el catálogo para la miga y las PRs. Solo lee (03).
 */
export const postgresWorkUnitRepository = (db: Database): WorkUnitRepository => ({
  async workUnits(ids) {
    if (ids !== null && ids.length === 0) return [];
    const { rows } = await db.execute<UnitRow & Record<string, unknown>>(sql`
      SELECT work_item_id, repository, number, title, type, state, state_reason,
             closed_at::text AS closed_at, charge_code_id, project_id, client_id,
             cost_eur::text AS cost_eur, api_cost_eur::text AS api_cost_eur, calls,
             first_use_at::text AS first_use_at, last_use_at::text AS last_use_at, sessions,
             persons, compactions, user_turns, has_initiator, cache_rate::text AS cache_rate,
             subagent_cost_eur::text AS subagent_cost_eur,
             peak_context_pct::text AS peak_context_pct, high_context_sessions, effort_dominant,
             change_requests, merged_change_requests, closed_unmerged,
             branch_created_at::text AS branch_created_at, ready_at::text AS ready_at,
             first_review_at::text AS first_review_at, merged_at::text AS merged_at,
             additions, deletions, changed_files, commits, review_rounds, ci_red, reopenings,
             forge_minutes::text AS forge_minutes, redmine_hours::text AS redmine_hours,
             estimated_hours::text AS estimated_hours
      FROM reporting.mv_work_units
      ${ids === null ? sql`` : sql`WHERE work_item_id IN (${uuids(ids)})`}`);
    return rows.map(toUnit);
  },

  async personCosts(personId, window) {
    const { rows } = await db.execute<{ work_item_id: string; cost_eur: string | null }>(sql`
      SELECT c.work_item_id, sum(c.cost_eur)::text AS cost_eur
      FROM reporting.mv_call_stats c
      WHERE c.person_id = ${personId} AND c.work_item_id IS NOT NULL
        ${window ? sql`AND c.occurred_at < ${at(window.endsAt)}` : sql``}
      GROUP BY c.work_item_id`);
    return new Map(rows.map((r) => [r.work_item_id, amount(r.cost_eur)]));
  },

  async usedIn(window, personId) {
    const { rows } = await db.execute<{ work_item_id: string }>(sql`
      SELECT DISTINCT c.work_item_id
      FROM reporting.mv_call_stats c
      WHERE c.work_item_id IS NOT NULL
        AND c.occurred_at >= ${at(window.startsAt)} AND c.occurred_at < ${at(window.endsAt)}
        ${personFilter(personId)}`);
    return new Set(rows.map((r) => r.work_item_id));
  },

  async lastUseAt(ids, personId) {
    if (ids.length === 0) return new Map();
    const { rows } = await db.execute<{ work_item_id: string; at: string }>(sql`
      SELECT c.work_item_id, max(c.occurred_at)::text AS at
      FROM reporting.mv_call_stats c
      WHERE c.work_item_id IN (${uuids(ids)}) ${personFilter(personId)}
      GROUP BY c.work_item_id`);
    return new Map(rows.map((r) => [r.work_item_id, new Date(r.at)]));
  },

  async weekFacts(ids, scope) {
    if (ids.length === 0) return new Map();
    const inWeek = sql`c.work_item_id IN (${uuids(ids)})
      AND c.occurred_at >= ${at(scope.startsAt)} AND c.occurred_at < ${at(scope.endsAt)}
      ${personFilter(scope.personId)}`;
    const sessions = await db.execute<{
      work_item_id: string;
      root_session_id: string;
      issue_cost: string | null;
      compactions: number;
      high_context: boolean | null;
      peak_context_pct: string | null;
      calls: number | null;
      cache_rate: string | null;
      duration_ms: string | null;
    }>(sql`
      SELECT c.work_item_id, c.root_session_id, sum(c.cost_eur)::text AS issue_cost,
             (count(*) FILTER (WHERE c.initiator = 'compaction'))::int AS compactions,
             s.high_context, s.peak_context_pct::text AS peak_context_pct, s.calls,
             s.cache_rate::text AS cache_rate,
             (extract(epoch FROM s.ended_at - s.started_at) * 1000)::text AS duration_ms
      FROM reporting.mv_call_stats c
      LEFT JOIN reporting.mv_session_stats s ON s.root_session_id = c.root_session_id
      WHERE ${inWeek}
      GROUP BY c.work_item_id, c.root_session_id, s.high_context, s.peak_context_pct, s.calls,
               s.cache_rate, s.ended_at, s.started_at`);
    const turns = await db.execute<{
      work_item_id: string;
      calls: number;
      effort: string | null;
      issue_cost: string | null;
    }>(sql`
      SELECT c.work_item_id, max(c.turn_calls)::int AS calls, max(c.turn_effort) AS effort,
             sum(c.cost_eur)::text AS issue_cost
      FROM reporting.mv_call_stats c
      WHERE ${inWeek} AND c.turn_seq IS NOT NULL
      GROUP BY c.work_item_id, c.root_session_id, c.turn_seq`);

    const facts = new Map<
      string,
      { costEur: Decimal; sessions: WeekSession[]; turns: WeekTurn[] }
    >();
    const of = (id: string) => {
      const f = facts.get(id) ?? { costEur: DECIMAL_ZERO, sessions: [], turns: [] };
      facts.set(id, f);
      return f;
    };
    for (const r of sessions.rows) {
      const f = of(r.work_item_id);
      const issueCostEur = amount(r.issue_cost);
      f.costEur = addDecimal(f.costEur, issueCostEur);
      f.sessions.push({
        rootSessionId: r.root_session_id,
        highContext: r.high_context ?? false,
        peakContextPct: num(r.peak_context_pct),
        durationMs: num(r.duration_ms) ?? 0,
        calls: r.calls ?? 0,
        cacheRate: num(r.cache_rate),
        issueCostEur,
        compactions: r.compactions,
      });
    }
    for (const r of turns.rows) {
      of(r.work_item_id).turns.push({
        calls: r.calls,
        effort: r.effort,
        issueCostEur: amount(r.issue_cost),
      });
    }
    return facts as ReadonlyMap<string, WeekIssueFacts>;
  },

  async unitSessions(workItemId) {
    const { rows } = await db.execute<{
      root_session_id: string;
      person_id: string;
      tool_kind: string;
      started_at: string;
      ended_at: string;
      first_issue_at: string;
      last_issue_at: string;
      issue_calls: number;
      issue_cost: string | null;
      calls: number;
      cost_eur: string;
      peak_context_pct: string | null;
      high_context: boolean;
      compactions: number;
      cache_rate: string | null;
      user_turns: number;
    }>(sql`
      SELECT c.root_session_id, s.person_id, s.tool_kind, s.started_at::text AS started_at,
             s.ended_at::text AS ended_at, min(c.occurred_at)::text AS first_issue_at,
             max(c.occurred_at)::text AS last_issue_at, count(*)::int AS issue_calls,
             sum(c.cost_eur)::text AS issue_cost, s.calls, s.cost_eur::text AS cost_eur,
             s.peak_context_pct::text AS peak_context_pct, s.high_context, s.compactions,
             s.cache_rate::text AS cache_rate, s.user_turns
      FROM reporting.mv_call_stats c
      JOIN reporting.mv_session_stats s ON s.root_session_id = c.root_session_id
      WHERE c.work_item_id = ${workItemId}::uuid
      GROUP BY c.root_session_id, s.person_id, s.tool_kind, s.started_at, s.ended_at, s.calls,
               s.cost_eur, s.peak_context_pct, s.high_context, s.compactions, s.cache_rate,
               s.user_turns
      ORDER BY min(c.occurred_at)`);
    return rows.map(
      (r): UnitSession => ({
        rootSessionId: r.root_session_id,
        personId: r.person_id as Id<"Person">,
        toolKind: r.tool_kind,
        startedAt: new Date(r.started_at),
        endedAt: new Date(r.ended_at),
        firstIssueAt: new Date(r.first_issue_at),
        lastIssueAt: new Date(r.last_issue_at),
        issueCalls: r.issue_calls,
        issueCostEur: amount(r.issue_cost),
        calls: r.calls,
        costEur: amount(r.cost_eur),
        peakContextPct: num(r.peak_context_pct),
        highContext: r.high_context,
        compactions: r.compactions,
        cacheRate: num(r.cache_rate),
        userTurns: r.user_turns,
      }),
    );
  },

  async modelMix(workItemId) {
    const { rows } = await db.execute<{
      model_id: string | null;
      model_name: string | null;
      effort: string | null;
      cost_eur: string | null;
      calls: number;
    }>(sql`
      SELECT c.model_id, m.display_name AS model_name, c.effort, sum(c.cost_eur)::text AS cost_eur,
             count(*)::int AS calls
      FROM reporting.mv_call_stats c
      LEFT JOIN pricing.models m ON m.id = c.model_id
      WHERE c.work_item_id = ${workItemId}::uuid
      GROUP BY c.model_id, m.display_name, c.effort
      ORDER BY sum(c.cost_eur) DESC NULLS LAST, c.model_id, c.effort`);
    return rows.map(
      (r): ModelShare => ({
        modelId: r.model_id,
        modelName: r.model_name,
        effort: r.effort,
        costEur: amount(r.cost_eur),
        calls: r.calls,
      }),
    );
  },

  async changeRequestsOf(workItemId) {
    const { rows } = await db.execute<{
      number: number;
      repository: string;
      title: string;
      state: string;
      created_at: string;
      branch_created_at: string | null;
      ready_at: string | null;
      first_review_at: string | null;
      merged_at: string | null;
      closed_at: string | null;
      additions: number | null;
      deletions: number | null;
      changed_files: number | null;
      commits: number | null;
      review_rounds: number;
      ci_red: boolean;
      reviewed_at: string[] | null;
      ci_red_at: string | null;
    }>(sql`
      SELECT cr.number, r.canonical AS repository, cr.title, cr.state,
             cr.created_at::text AS created_at, b.created_at::text AS branch_created_at,
             cr.ready_at::text AS ready_at,
             (SELECT min(v.submitted_at) FROM catalog.change_request_reviews v
              WHERE v.change_request_id = cr.id AND NOT v.by_bot)::text AS first_review_at,
             cr.merged_at::text AS merged_at, cr.closed_at::text AS closed_at, cr.additions,
             cr.deletions, cr.changed_files, cr.commits,
             (SELECT count(DISTINCT coalesce(v.commit_sha, 'review:' || v.external_id))
              FROM catalog.change_request_reviews v
              WHERE v.change_request_id = cr.id AND NOT v.by_bot)::int AS review_rounds,
             coalesce((SELECT bool_or(k.conclusion IN ('failure', 'timed_out')
                                      AND k.completed_at <= coalesce(cr.merged_at, 'infinity'::timestamptz))
                       FROM catalog.change_request_checks k
                       WHERE k.change_request_id = cr.id), false) AS ci_red,
             (SELECT to_json(array_agg(v.submitted_at ORDER BY v.submitted_at))
              FROM catalog.change_request_reviews v
              WHERE v.change_request_id = cr.id AND NOT v.by_bot) AS reviewed_at,
             (SELECT min(k.completed_at) FROM catalog.change_request_checks k
              WHERE k.change_request_id = cr.id AND k.conclusion IN ('failure', 'timed_out')
                AND k.completed_at <= coalesce(cr.merged_at, 'infinity'::timestamptz))::text AS ci_red_at
      FROM catalog.change_request_work_items cw
      JOIN catalog.change_requests cr ON cr.id = cw.change_request_id
      JOIN catalog.repositories r ON r.id = cr.repository_id
      LEFT JOIN catalog.branches b ON b.repository_id = cr.repository_id AND b.name = cr.head_branch
      WHERE cw.work_item_id = ${workItemId}::uuid
      ORDER BY cr.created_at`);
    return rows.map(
      (r): UnitChangeRequest => ({
        repository: r.repository,
        number: r.number,
        title: r.title,
        state: r.state,
        createdAt: new Date(r.created_at),
        branchCreatedAt: date(r.branch_created_at),
        readyAt: date(r.ready_at),
        firstReviewAt: date(r.first_review_at),
        mergedAt: date(r.merged_at),
        closedAt: date(r.closed_at),
        additions: r.additions,
        deletions: r.deletions,
        changedFiles: r.changed_files,
        commits: r.commits,
        reviewRounds: r.review_rounds,
        ciRed: r.ci_red,
        reviewedAt: (r.reviewed_at ?? []).map((t) => new Date(t)),
        ciRedAt: date(r.ci_red_at),
      }),
    );
  },

  async placement(workItemId) {
    const { rows } = await db.execute<{
      client_id: string | null;
      client_name: string | null;
      project_id: string | null;
      project_name: string | null;
      charge_code_id: string | null;
      charge_code_name: string | null;
      charge_code_number: string | null;
    }>(sql`
      SELECT cl.id AS client_id, cl.name AS client_name, p.id AS project_id, p.name AS project_name,
             cc.id AS charge_code_id, cc.name AS charge_code_name, x.external_id AS charge_code_number
      FROM catalog.work_items w
      LEFT JOIN catalog.charge_codes cc ON cc.id = w.charge_code_id
      LEFT JOIN catalog.projects p ON p.id = cc.project_id
      LEFT JOIN catalog.clients cl ON cl.id = p.client_id
      LEFT JOIN catalog.external_refs x
        ON x.entity_type = 'charge_code' AND x.entity_id = cc.id AND x.system = 'redmine'
       AND x.kind = 'issue'
      WHERE w.id = ${workItemId}::uuid`);
    const r = rows[0];
    if (!r) return null;
    const placement: UnitPlacement = {
      client: r.client_id && r.client_name ? { id: r.client_id, name: r.client_name } : null,
      project: r.project_id && r.project_name ? { id: r.project_id, name: r.project_name } : null,
      chargeCode:
        r.charge_code_id && r.charge_code_name
          ? { id: r.charge_code_id, name: r.charge_code_name, number: r.charge_code_number }
          : null,
    };
    return placement;
  },

  async personNames(ids) {
    if (ids.length === 0) return new Map();
    const { rows } = await db.execute<{ id: string; name: string }>(sql`
      SELECT id, name FROM identity.persons WHERE id IN (${uuids(ids)})`);
    return new Map(rows.map((r) => [r.id, r.name]));
  },

  async traces(ids, window, personId) {
    if (ids.length === 0) return new Map();
    const { rows } = await db.execute<{
      work_item_id: string;
      day: string;
      cost_eur: string | null;
      high_context: boolean;
    }>(sql`
      SELECT c.work_item_id,
             min((c.occurred_at AT TIME ZONE ${BUSINESS_TIME_ZONE})::date)::text AS day,
             sum(c.cost_eur)::text AS cost_eur, coalesce(s.high_context, false) AS high_context
      FROM reporting.mv_call_stats c
      LEFT JOIN reporting.mv_session_stats s ON s.root_session_id = c.root_session_id
      WHERE c.work_item_id IN (${uuids(ids)})
        AND c.occurred_at >= ${at(window.startsAt)} AND c.occurred_at < ${at(window.endsAt)}
        ${personFilter(personId)}
      GROUP BY c.work_item_id, c.root_session_id, s.high_context
      ORDER BY 1, 2, min(c.occurred_at)`);
    const out = new Map<string, IssueSession[]>();
    for (const r of rows) {
      const list = out.get(r.work_item_id) ?? [];
      list.push({ day: r.day as Day, costEur: amount(r.cost_eur), highContext: r.high_context });
      out.set(r.work_item_id, list);
    }
    return out;
  },

  async projectNames(ids) {
    if (ids.length === 0) return new Map();
    const { rows } = await db.execute<{ id: string; name: string }>(sql`
      SELECT id, name FROM catalog.projects WHERE id IN (${uuids(ids)})`);
    return new Map(rows.map((r) => [r.id, r.name]));
  },

  async labelsOf(workItemId) {
    const { rows } = await db.execute<{ labels: string[] | null }>(sql`
      SELECT labels FROM catalog.work_items WHERE id = ${workItemId}::uuid`);
    return rows[0]?.labels ?? [];
  },

  async personsOf(ids) {
    if (ids.length === 0) return new Map();
    const { rows } = await db.execute<{ work_item_id: string; person_id: string }>(sql`
      SELECT DISTINCT c.work_item_id, c.person_id
      FROM reporting.mv_call_stats c
      WHERE c.work_item_id IN (${uuids(ids)})`);
    const out = new Map<string, Id<"Person">[]>();
    for (const r of rows) {
      const list = out.get(r.work_item_id) ?? [];
      list.push(r.person_id as Id<"Person">);
      out.set(r.work_item_id, list);
    }
    return out;
  },
});
