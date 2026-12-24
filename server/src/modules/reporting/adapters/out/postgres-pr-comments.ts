import { sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import { type Id, parseDecimal } from "../../../../shared/kernel/index.ts";
import type {
  ChargeCodeRef,
  PrCommentRepository,
  PrTarget,
  StoredComment,
} from "../../application/pr-comments.ts";
import type { ClosingIssue, PrCostRow } from "../../domain/pr-comment.ts";
import { prComments } from "./schema.ts";

type ChangeRequestId = Id<"ChangeRequest">;

const uuidList = (ids: readonly string[]) =>
  sql`ARRAY[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

/** reporting solo lee de los demás esquemas (D116); escribe únicamente `pr_comments`. */
export const postgresPrCommentRepository = (db: Database): PrCommentRepository => ({
  async targets(filter, createdSince) {
    const where =
      "ids" in filter
        ? filter.ids.length === 0
          ? sql`false`
          : sql`c.id = ANY(${uuidList(filter.ids)})`
        : sql`(c.state IN ('open', 'draft') OR coalesce(c.merged_at, c.closed_at) >= ${filter.closedSince.toISOString()}::timestamptz)`;
    const recent = createdSince
      ? sql`AND c.created_at >= ${createdSince.toISOString()}::timestamptz`
      : sql``;
    const rows = await db.execute<{
      id: string;
      canonical: string;
      number: number;
      visibility: string | null;
    }>(sql`
      SELECT c.id, r.canonical, c.number, r.visibility
      FROM catalog.change_requests c
      JOIN catalog.repositories r ON r.id = c.repository_id
      WHERE ${where} ${recent}
      ORDER BY r.canonical, c.number`);
    return rows.rows.map(
      (r): PrTarget => ({
        id: r.id as ChangeRequestId,
        repository: r.canonical,
        number: Number(r.number),
        visibility: r.visibility,
      }),
    );
  },

  async costs(ids) {
    const out = new Map<ChangeRequestId, PrCostRow[]>();
    if (ids.length === 0) return out;
    const rows = await db.execute<{
      change_request_id: string;
      tool_kind: string;
      charge_code_id: string | null;
      cost_eur: string;
    }>(sql`
      SELECT change_request_id, tool_kind, charge_code_id, cost_eur::text
      FROM reporting.v_change_request_costs
      WHERE change_request_id = ANY(${uuidList(ids)})`);
    for (const r of rows.rows) {
      const cost = parseDecimal(r.cost_eur);
      if (!cost) throw new Error(`v_change_request_costs: cost_eur ${r.cost_eur}`);
      const id = r.change_request_id as ChangeRequestId;
      const list = out.get(id) ?? [];
      list.push({ toolKind: r.tool_kind, chargeCodeId: r.charge_code_id, costEur: cost });
      out.set(id, list);
    }
    return out;
  },

  async chargeCodes(ids) {
    const out = new Map<string, ChargeCodeRef>();
    if (ids.length === 0) return out;
    const rows = await db.execute<{ id: string; name: string; ref: string | null }>(sql`
      SELECT cc.id, cc.name,
        (SELECT x.external_id FROM catalog.external_refs x
         WHERE x.entity_type = 'charge_code' AND x.entity_id = cc.id
         ORDER BY x.external_id LIMIT 1) AS ref
      FROM catalog.charge_codes cc
      WHERE cc.id = ANY(${uuidList(ids)})`);
    for (const r of rows.rows) out.set(r.id, { ref: r.ref, name: r.name });
    return out;
  },

  async closingIssues(ids) {
    const out = new Map<ChangeRequestId, ClosingIssue[]>();
    if (ids.length === 0) return out;
    const rows = await db.execute<{
      change_request_id: string;
      work_item_id: string;
      canonical: string;
      number: number;
      type: string | null;
    }>(sql`
      SELECT cw.change_request_id, w.id AS work_item_id, r.canonical, w.number, w.type
      FROM catalog.change_request_work_items cw
      JOIN catalog.work_items w ON w.id = cw.work_item_id
      JOIN catalog.repositories r ON r.id = w.repository_id
      WHERE cw.change_request_id = ANY(${uuidList(ids)})`);
    for (const r of rows.rows) {
      const id = r.change_request_id as ChangeRequestId;
      const list = out.get(id) ?? [];
      list.push({
        workItemId: r.work_item_id,
        repository: r.canonical,
        number: Number(r.number),
        type: r.type,
      });
      out.set(id, list);
    }
    return out;
  },

  async stored(ids) {
    const out = new Map<ChangeRequestId, StoredComment>();
    if (ids.length === 0) return out;
    const rows = await db.execute<{
      change_request_id: string;
      external_comment_id: string;
      body_hash: string;
    }>(sql`
      SELECT change_request_id, external_comment_id, body_hash
      FROM reporting.pr_comments
      WHERE change_request_id = ANY(${uuidList(ids)})`);
    for (const r of rows.rows) {
      out.set(r.change_request_id as ChangeRequestId, {
        externalId: r.external_comment_id,
        bodyHash: r.body_hash,
      });
    }
    return out;
  },

  async save(id, comment, at) {
    await db
      .insert(prComments)
      .values({
        changeRequestId: id,
        externalCommentId: comment.externalId,
        bodyHash: comment.bodyHash,
        updatedAt: at,
      })
      .onConflictDoUpdate({
        target: prComments.changeRequestId,
        set: {
          externalCommentId: comment.externalId,
          bodyHash: comment.bodyHash,
          updatedAt: at,
        },
      });
  },
});
