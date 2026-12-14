import { and, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import { newId } from "../../../../shared/kernel/index.ts";
import type { CodeRepository, StoredRepository, StoredWorkItem } from "../../application/ports.ts";
import type { ChargeCodeError, ChargeCodeId } from "../../domain/charge-code.ts";
import type { RepositoryId, WorkItemId } from "../../domain/work-item.ts";
import {
  branches,
  chargeCodes,
  externalRefs,
  repositories,
  webhookDeliveries,
  workItemBranches,
  workItemEvents,
  workItems,
} from "./schema.ts";

/** Las issues se enlazan con su id estable: `<id del repo en GitHub>#<número>` (D118). */
const ISSUE_REF = { entityType: "work_item", system: "github", kind: "issue" } as const;
/** Las tareas de Redmine, como las guarda `catalog.syncRedmine`. */
const TASK_REF = { entityType: "charge_code", system: "redmine", kind: "issue" } as const;

export const issueRefOf = (repositoryExternalId: number, number: number): string =>
  `${repositoryExternalId}#${number}`;

type RepositoryRow = typeof repositories.$inferSelect;
type WorkItemRow = typeof workItems.$inferSelect;

const toRepository = (r: RepositoryRow): StoredRepository => ({
  id: r.id as RepositoryId,
  externalId: r.githubId,
  canonical: r.canonical,
  issuesSyncedAt: r.issuesSyncedAt,
});

const toWorkItem = (r: WorkItemRow): StoredWorkItem => ({
  id: r.id as WorkItemId,
  repositoryId: r.repositoryId as RepositoryId,
  number: r.number,
  link: {
    chargeCodeId: (r.chargeCodeId as ChargeCodeId | null) ?? null,
    error: (r.chargeCodeError as ChargeCodeError | null) ?? null,
    ref: r.chargeCodeRef,
  },
  deleted: r.deletedAt !== null,
});

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Otro repositorio con ese nombre (borrado en GitHub y creado otro igual, D118): deja de ser su
 * nombre canónico y pasa a sus alias. Así el nombre único es del repo vivo y la búsqueda por nombre,
 * que prefiere el canónico, lleva los usos nuevos al repo nuevo.
 */
const freeName = async (tx: Tx, canonical: string, keep: string | null): Promise<void> => {
  const [stale] = await tx
    .select()
    .from(repositories)
    .where(eq(repositories.canonical, canonical))
    .for("update");
  if (!stale || stale.id === keep) return;
  await tx
    .update(repositories)
    .set({
      canonical: `${canonical}#${stale.githubId ?? stale.id}`,
      aliases: [...new Set([...stale.aliases, canonical])],
    })
    .where(eq(repositories.id, stale.id));
};

export const postgresCodeRepository = (db: Database): CodeRepository => {
  const insertIssueRef = async (
    tx: Pick<Database, "insert">,
    workItemId: string,
    repositoryExternalId: number | null,
    number: number,
  ) => {
    if (repositoryExternalId === null) return;
    await tx
      .insert(externalRefs)
      .values({
        id: newId(),
        entityType: ISSUE_REF.entityType,
        entityId: workItemId,
        system: ISSUE_REF.system,
        kind: ISSUE_REF.kind,
        externalId: issueRefOf(repositoryExternalId, number),
      })
      .onConflictDoNothing();
  };

  return {
    async upsertRepository(up) {
      return db.transaction(async (tx) => {
        const [byId] = await tx
          .select()
          .from(repositories)
          .where(eq(repositories.githubId, up.externalId))
          .for("update");
        const [byName] = byId
          ? []
          : await tx
              .select()
              .from(repositories)
              .where(
                and(
                  isNull(repositories.githubId),
                  sql`lower(${repositories.canonical}) = lower(${up.canonical})`,
                ),
              )
              .for("update");
        const current = byId ?? byName;
        await freeName(tx, up.canonical, current?.id ?? null);
        if (!current) {
          await tx
            .insert(repositories)
            .values({
              id: newId(),
              githubId: up.externalId,
              canonical: up.canonical,
              defaultBranch: up.defaultBranch,
            })
            .onConflictDoNothing();
          const [row] = await tx
            .select()
            .from(repositories)
            .where(eq(repositories.githubId, up.externalId));
          if (!row) throw new Error(`repository ${up.canonical} not stored`);
          return toRepository(row);
        }
        // Renombrado o transferido (D118): el nombre anterior queda como alias.
        const renamed = current.canonical !== up.canonical;
        const aliases = renamed
          ? [...new Set([...current.aliases, current.canonical])].filter(
              (a) => a.toLowerCase() !== up.canonical.toLowerCase(),
            )
          : current.aliases;
        const [row] = await tx
          .update(repositories)
          .set({
            githubId: up.externalId,
            canonical: up.canonical,
            aliases,
            defaultBranch: up.defaultBranch,
          })
          .where(eq(repositories.id, current.id))
          .returning();
        if (!row) throw new Error(`repository ${up.canonical} vanished`);
        return toRepository(row);
      });
    },

    async listRepositories() {
      const rows = await db.select().from(repositories).where(isNotNull(repositories.githubId));
      return rows.map(toRepository);
    },

    async setIssuesSyncedAt(id, at) {
      await db.update(repositories).set({ issuesSyncedAt: at }).where(eq(repositories.id, id));
    },

    async findWorkItem(repositoryId, number) {
      const [row] = await db
        .select()
        .from(workItems)
        .where(and(eq(workItems.repositoryId, repositoryId), eq(workItems.number, number)));
      return row ? toWorkItem(row) : null;
    },

    async saveIssue(repository, issue, link) {
      return db.transaction(async (tx) => {
        const values = {
          title: issue.title,
          state: issue.state,
          chargeCodeId: link.chargeCodeId,
          chargeCodeError: link.error,
          chargeCodeRef: link.ref,
          type: issue.type,
          labels: [...issue.labels],
          closedAt: issue.closedAt,
          stateReason: issue.stateReason,
          deletedAt: null,
          updatedAt: issue.updatedAt,
        };
        const inserted = await tx
          .insert(workItems)
          .values({ id: newId(), repositoryId: repository.id, number: issue.number, ...values })
          .onConflictDoNothing()
          .returning();
        const created = inserted.length > 0;
        const [row] = created
          ? inserted
          : await tx
              .update(workItems)
              .set(values)
              .where(
                and(eq(workItems.repositoryId, repository.id), eq(workItems.number, issue.number)),
              )
              .returning();
        if (!row) throw new Error(`work item ${repository.canonical}#${issue.number} not stored`);
        await insertIssueRef(tx, row.id, repository.externalId, issue.number);
        const newBranches =
          issue.linkedBranches.length === 0
            ? []
            : await tx
                .insert(workItemBranches)
                .values(
                  [...new Set(issue.linkedBranches)].map((branch) => ({
                    workItemId: row.id,
                    repositoryId: repository.id,
                    branch,
                  })),
                )
                .onConflictDoNothing()
                .returning({ branch: workItemBranches.branch });
        if (issue.reopened.length > 0) {
          await tx
            .insert(workItemEvents)
            .values(
              issue.reopened.map((e) => ({
                workItemId: row.id,
                externalId: e.externalId,
                kind: "reopened",
                at: e.at,
              })),
            )
            .onConflictDoNothing();
        }
        return {
          workItem: toWorkItem(row),
          created,
          newBranches: newBranches.map((b) => b.branch),
        };
      });
    },

    async moveWorkItem(id, to, number) {
      return db.transaction(async (tx) => {
        const [taken] = await tx
          .select({ id: workItems.id })
          .from(workItems)
          .where(and(eq(workItems.repositoryId, to.id), eq(workItems.number, number)));
        if (taken) return taken.id === id;
        await tx
          .update(workItems)
          .set({ repositoryId: to.id, number, deletedAt: null })
          .where(eq(workItems.id, id));
        // La referencia anterior se queda: es el alias que sigue llevando al mismo work item.
        await insertIssueRef(tx, id, to.externalId, number);
        return true;
      });
    },

    async markWorkItemDeleted(id, at) {
      await db
        .update(workItems)
        .set({ deletedAt: at })
        .where(and(eq(workItems.id, id), isNull(workItems.deletedAt)));
    },

    async insertBranch(repositoryId, name, at) {
      const rows = await db
        .insert(branches)
        .values({ repositoryId, name, createdAt: at })
        .onConflictDoNothing()
        .returning({ name: branches.name });
      return rows.length > 0;
    },

    async resolveChargeCodeRef(ref) {
      const [row] = await db
        .select({
          id: chargeCodes.id,
          status: chargeCodes.status,
          deletedAt: chargeCodes.deletedAt,
        })
        .from(externalRefs)
        .innerJoin(chargeCodes, eq(chargeCodes.id, externalRefs.entityId))
        .where(
          and(
            eq(externalRefs.entityType, TASK_REF.entityType),
            eq(externalRefs.system, TASK_REF.system),
            eq(externalRefs.kind, TASK_REF.kind),
            eq(externalRefs.externalId, ref),
          ),
        );
      if (!row) return null;
      return {
        kind: "known",
        id: row.id as ChargeCodeId,
        status: row.status === "closed" ? "closed" : "open",
        deleted: row.deletedAt !== null,
      };
    },

    async pendingLinks() {
      const rows = await db
        .select({ id: workItems.id, ref: workItems.chargeCodeRef })
        .from(workItems)
        .where(and(isNotNull(workItems.chargeCodeRef), isNull(workItems.chargeCodeId)));
      return rows.flatMap((r) => (r.ref === null ? [] : [{ id: r.id as WorkItemId, ref: r.ref }]));
    },

    async setLink(id, link) {
      await db
        .update(workItems)
        .set({
          chargeCodeId: link.chargeCodeId,
          chargeCodeError: link.error,
          chargeCodeRef: link.ref,
        })
        .where(eq(workItems.id, id));
    },

    async recordDelivery(deliveryId, event, at) {
      const rows = await db
        .insert(webhookDeliveries)
        .values({ deliveryId, event, receivedAt: at })
        .onConflictDoNothing()
        .returning({ id: webhookDeliveries.deliveryId });
      return rows.length > 0;
    },

    async forgetDelivery(deliveryId) {
      await db.delete(webhookDeliveries).where(eq(webhookDeliveries.deliveryId, deliveryId));
    },

    async pruneDeliveries(before) {
      const rows = await db
        .delete(webhookDeliveries)
        .where(lt(webhookDeliveries.receivedAt, before))
        .returning({ id: webhookDeliveries.deliveryId });
      return rows.length;
    },
  };
};
