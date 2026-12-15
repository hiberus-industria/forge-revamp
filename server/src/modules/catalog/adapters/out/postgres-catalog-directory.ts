import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import type {
  CatalogDirectory,
  ChargeCodeLabel,
  WorkItemLabel,
} from "../../application/directory.ts";
import type { ChargeCodeError, ChargeCodeId } from "../../domain/charge-code.ts";
import type { WorkItemId } from "../../domain/work-item.ts";

interface ChargeCodeRow {
  id: string;
  number: string | null;
  name: string;
  project_name: string;
  client_name: string;
  usable: boolean;
}

interface WorkItemRow {
  id: string;
  repository: string;
  number: number;
  title: string;
  state: string;
  charge_code_id: string | null;
  charge_code_error: string | null;
}

/** Tarea con su número en Redmine (`external_refs`), proyecto, cliente y si admite imputación. */
const chargeCodeSelect = sql`
  SELECT cc.id, r.external_id AS number, cc.name, p.name AS project_name, c.name AS client_name,
         (cc.status = 'open' AND cc.deleted_at IS NULL AND p.archived_at IS NULL) AS usable
  FROM catalog.charge_codes cc
  JOIN catalog.projects p ON p.id = cc.project_id
  JOIN catalog.clients c ON c.id = p.client_id
  LEFT JOIN catalog.external_refs r
    ON r.entity_type = 'charge_code' AND r.entity_id = cc.id AND r.system = 'redmine' AND r.kind = 'issue'`;

const workItemSelect = sql`
  SELECT w.id, repo.canonical AS repository, w.number, w.title, w.state, w.charge_code_id,
         w.charge_code_error
  FROM catalog.work_items w
  JOIN catalog.repositories repo ON repo.id = w.repository_id`;

const toChargeCode = (r: ChargeCodeRow): ChargeCodeLabel => ({
  id: r.id as ChargeCodeId,
  number: r.number,
  name: r.name,
  projectName: r.project_name,
  clientName: r.client_name,
  usable: r.usable,
});

const toWorkItem = (r: WorkItemRow): WorkItemLabel => ({
  id: r.id as WorkItemId,
  repository: r.repository,
  number: r.number,
  title: r.title,
  state: r.state,
  chargeCodeId: (r.charge_code_id as ChargeCodeId | null) ?? null,
  chargeCodeError: (r.charge_code_error as ChargeCodeError | null) ?? null,
});

const uuidArray = (ids: readonly string[]): SQL => sql`${`{${ids.join(",")}}`}::uuid[]`;

/** `%texto%` para ILIKE, sin que `%`, `_` o `\` de la búsqueda hagan de comodín. */
const containing = (q: string): string => `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

/** Proyectos de los que la persona es miembro en el gestor (copia de `project_members`). */
const myProjects = (personId: string): SQL =>
  sql`SELECT project_id FROM catalog.project_members WHERE person_id = ${personId}`;

export const postgresCatalogDirectory = (db: Database): CatalogDirectory => ({
  async chargeCodeLabels(ids) {
    if (ids.length === 0) return new Map();
    const { rows } = await db.execute<ChargeCodeRow & Record<string, unknown>>(
      sql`${chargeCodeSelect} WHERE cc.id = ANY(${uuidArray(ids)})`,
    );
    return new Map(rows.map((r) => [r.id as ChargeCodeId, toChargeCode(r)]));
  },

  async workItemLabels(ids) {
    if (ids.length === 0) return new Map();
    const { rows } = await db.execute<WorkItemRow & Record<string, unknown>>(
      sql`${workItemSelect} WHERE w.id = ANY(${uuidArray(ids)})`,
    );
    return new Map(rows.map((r) => [r.id as WorkItemId, toWorkItem(r)]));
  },

  async searchTargets(personId, query, limit) {
    const q = query.trim();
    // `#4902`, `4902`, `repo#56`: el número de la tarea o de la issue.
    const numberMatch = /^(?:.*#)?(\d+)$/.exec(q);
    const number = numberMatch?.[1] ?? null;
    const like = containing(q);
    const codes = await db.execute<ChargeCodeRow & Record<string, unknown>>(sql`
      ${chargeCodeSelect}
      WHERE cc.status = 'open' AND cc.deleted_at IS NULL AND p.archived_at IS NULL
        AND cc.project_id IN (${myProjects(personId)})
        AND (${number === null ? sql`false` : sql`r.external_id = ${number}`} OR cc.name ILIKE ${like})
      ORDER BY (r.external_id = ${number ?? ""}) DESC, cc.name
      LIMIT ${limit}`);
    const items = await db.execute<WorkItemRow & Record<string, unknown>>(sql`
      ${workItemSelect}
      WHERE w.deleted_at IS NULL
        AND (${number === null ? sql`false` : sql`w.number = ${Number(number)}`} OR w.title ILIKE ${like})
      ORDER BY (w.state = 'open') DESC, w.updated_at DESC
      LIMIT ${limit}`);
    return { chargeCodes: codes.rows.map(toChargeCode), workItems: items.rows.map(toWorkItem) };
  },

  async assignedChargeCodes(personId, limit) {
    const { rows } = await db.execute<ChargeCodeRow & Record<string, unknown>>(sql`
      ${chargeCodeSelect}
      WHERE cc.status = 'open' AND cc.deleted_at IS NULL AND p.archived_at IS NULL
        AND EXISTS (
          SELECT 1 FROM catalog.project_members m
          WHERE m.project_id = cc.project_id AND m.person_id = ${personId}
            AND m.external_user = cc.assignee_external_user)
      ORDER BY cc.synced_at DESC, cc.name
      LIMIT ${limit}`);
    return rows.map(toChargeCode);
  },

  async trackerHours(personId, day, exclude = []) {
    const { rows } = await db.execute<{ hours: string | null }>(sql`
      SELECT sum(hours)::text AS hours FROM catalog.project_time_entries
      WHERE person_id = ${personId} AND day = ${day}::date AND deleted_at IS NULL
        AND NOT (external_id = ANY(${`{${exclude.map((id) => `"${id}"`).join(",")}}`}::text[]))`);
    return Number(rows[0]?.hours ?? 0);
  },
});
