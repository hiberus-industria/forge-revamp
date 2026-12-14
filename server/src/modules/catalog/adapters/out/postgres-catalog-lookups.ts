import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import { type CatalogLookups, keyOf } from "../../application/lookups.ts";
import type { ChargeCodeId } from "../../domain/charge-code.ts";
import type { RepositoryId, WorkItemId } from "../../domain/work-item.ts";
import { chargeCodes, projects, repositories, workItemBranches, workItems } from "./schema.ts";

const lower = (names: readonly string[]): string[] => [
  ...new Set(names.map((n) => n.toLowerCase())),
];

export const postgresCatalogLookups = (db: Database): CatalogLookups => ({
  async repositoriesByName(names) {
    const wanted = lower(names);
    if (wanted.length === 0) return new Map();
    const list = sql.join(
      wanted.map((n) => sql`${n}`),
      sql`, `,
    );
    const rows = await db
      .select({
        id: repositories.id,
        canonical: repositories.canonical,
        aliases: repositories.aliases,
      })
      .from(repositories)
      .where(
        or(
          sql`lower(${repositories.canonical}) IN (${list})`,
          sql`EXISTS (SELECT 1 FROM unnest(${repositories.aliases}) a WHERE lower(a) IN (${list}))`,
        ),
      );
    const byName = new Map<string, RepositoryId>();
    // El canónico gana a un alias que otro repositorio heredó al renombrarse (D118).
    for (const r of rows) {
      for (const alias of r.aliases) {
        const name = alias.toLowerCase();
        if (!byName.has(name)) byName.set(name, r.id as RepositoryId);
      }
    }
    for (const r of rows) byName.set(r.canonical.toLowerCase(), r.id as RepositoryId);
    const out = new Map<string, RepositoryId>();
    for (const name of names) {
      const id = byName.get(name.toLowerCase());
      if (id) out.set(name, id);
    }
    return out;
  },

  async repositoryNames(id) {
    const [row] = await db
      .select({ canonical: repositories.canonical, aliases: repositories.aliases })
      .from(repositories)
      .where(eq(repositories.id, id));
    if (!row) return [];
    // Los usos guardan el nombre en minúsculas (gitctx); se prueban las dos formas.
    return [...new Set([row.canonical, ...row.aliases].flatMap((n) => [n, n.toLowerCase()]))];
  },

  async workItemsByLinkedBranch(keys) {
    if (keys.length === 0) return new Map();
    const rows = await db
      .select({
        repositoryId: workItemBranches.repositoryId,
        branch: workItemBranches.branch,
        workItemId: workItemBranches.workItemId,
      })
      .from(workItemBranches)
      .innerJoin(workItems, eq(workItems.id, workItemBranches.workItemId))
      .where(
        and(
          inArray(workItemBranches.repositoryId, [...new Set(keys.map((k) => k.repositoryId))]),
          inArray(workItemBranches.branch, [...new Set(keys.map((k) => k.branch))]),
        ),
      )
      .orderBy(asc(workItems.number), asc(workItems.id));
    const out = new Map<string, WorkItemId>();
    for (const r of rows) {
      const key = keyOf({ repositoryId: r.repositoryId as RepositoryId, branch: r.branch });
      if (!out.has(key)) out.set(key, r.workItemId as WorkItemId);
    }
    return out;
  },

  async workItemsByNumber(keys) {
    if (keys.length === 0) return new Map();
    const rows = await db
      .select({ id: workItems.id, repositoryId: workItems.repositoryId, number: workItems.number })
      .from(workItems)
      .where(
        and(
          inArray(workItems.repositoryId, [...new Set(keys.map((k) => k.repositoryId))]),
          inArray(workItems.number, [...new Set(keys.map((k) => k.number))]),
        ),
      );
    return new Map(
      rows.map((r) => [
        keyOf({ repositoryId: r.repositoryId as RepositoryId, number: r.number }),
        r.id as WorkItemId,
      ]),
    );
  },

  async workItemChargeCodes(ids) {
    if (ids.length === 0) return new Map();
    const rows = await db
      .select({ id: workItems.id, chargeCodeId: workItems.chargeCodeId })
      .from(workItems)
      .where(inArray(workItems.id, [...ids]));
    return new Map(
      rows.map((r) => [r.id as WorkItemId, (r.chargeCodeId as ChargeCodeId | null) ?? null]),
    );
  },

  async usableChargeCodes(ids) {
    if (ids.length === 0) return new Set();
    const rows = await db
      .select({ id: chargeCodes.id })
      .from(chargeCodes)
      .innerJoin(projects, eq(projects.id, chargeCodes.projectId))
      .where(
        and(
          inArray(chargeCodes.id, [...ids]),
          eq(chargeCodes.status, "open"),
          isNull(chargeCodes.deletedAt),
          isNull(projects.archivedAt),
        ),
      );
    return new Set(rows.map((r) => r.id as ChargeCodeId));
  },

  async workItemsWithChargeCodes(ids) {
    if (ids.length === 0) return [];
    const rows = await db
      .select({ id: workItems.id })
      .from(workItems)
      .where(inArray(workItems.chargeCodeId, [...ids]));
    return rows.map((r) => r.id as WorkItemId);
  },
});
