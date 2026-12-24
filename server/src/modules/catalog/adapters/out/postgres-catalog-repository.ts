import { and, asc, eq, gte, inArray, isNull, lt, lte, ne, notInArray, or, sql } from "drizzle-orm";
import type { Database } from "../../../../shared/db/client.ts";
import { type Day, newId } from "../../../../shared/kernel/index.ts";
import type { CatalogRepository, ChargeCodeChange } from "../../application/ports.ts";
import type {
  ChargeCode,
  ChargeCodeId,
  ChargeCodeStatus,
  UpstreamTask,
} from "../../domain/charge-code.ts";
import type { Client, ClientId } from "../../domain/client.ts";
import {
  type ExternalProject,
  isUndecided,
  type Project,
  type ProjectId,
} from "../../domain/project.ts";
import {
  chargeCodes,
  clients,
  externalProjects,
  externalRefs,
  projectMembers,
  projects,
  projectTimeEntries,
  workItems,
} from "./schema.ts";

/** El gestor de tareas de Forge es Redmine (D18): `system` de los vínculos externos. */
const SYSTEM = "redmine";
const PROJECT_REF = { entityType: "project", kind: "project" } as const;
const TASK_REF = { entityType: "charge_code", kind: "issue" } as const;

type ClientRow = typeof clients.$inferSelect;
type ChargeCodeRow = typeof chargeCodes.$inferSelect;

const toClient = (r: ClientRow): Client => ({
  id: r.id as ClientId,
  name: r.name,
  internal: r.internal,
  archivedAt: r.archivedAt,
});

const toChargeCode = (r: ChargeCodeRow, externalId: string): ChargeCode => ({
  id: r.id as ChargeCodeId,
  projectId: r.projectId as ProjectId,
  externalId,
  name: r.name,
  status: r.status as ChargeCodeStatus,
  assigneeExternalUser: r.assigneeExternalUser,
  estimatedHours: r.estimatedHours,
  deletedAt: r.deletedAt,
});

/** `23505`: violación de unicidad (nombre de cliente o vínculo externo repetido). */
const isUniqueViolation = (e: unknown): boolean =>
  typeof e === "object" &&
  e !== null &&
  ((e as { code?: string }).code === "23505" ||
    (e as { cause?: { code?: string } }).cause?.code === "23505");

const projectRefJoin = and(
  eq(externalRefs.entityId, projects.id),
  eq(externalRefs.entityType, PROJECT_REF.entityType),
  eq(externalRefs.system, SYSTEM),
  eq(externalRefs.kind, PROJECT_REF.kind),
);

const taskRefJoin = and(
  eq(externalRefs.entityId, chargeCodes.id),
  eq(externalRefs.entityType, TASK_REF.entityType),
  eq(externalRefs.system, SYSTEM),
  eq(externalRefs.kind, TASK_REF.kind),
);

/** Mismos datos de la tarea en la partida (sin contar `synced_at`). */
const sameTask = (row: ChargeCodeRow, projectId: string, t: UpstreamTask): boolean =>
  row.projectId === projectId &&
  row.name === t.name &&
  row.status === (t.closed ? "closed" : "open") &&
  row.assigneeExternalUser === t.assigneeExternalUser &&
  (row.estimatedHours === null ? null : Number(row.estimatedHours)) ===
    (t.estimatedHours === null ? null : Number(t.estimatedHours)) &&
  row.deletedAt === null;

export const postgresCatalogRepository = (db: Database): CatalogRepository => {
  const activeProjectsOf = async (id: ClientId) => {
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(projects)
      .where(and(eq(projects.clientId, id), isNull(projects.archivedAt)));
    return row?.n ?? 0;
  };

  const listProjects = async () => {
    const rows = await db
      .select({
        id: projects.id,
        clientId: projects.clientId,
        name: projects.name,
        archivedAt: projects.archivedAt,
        externalId: externalRefs.externalId,
        // Columnas de la consulta externa con su tabla: dentro de la subconsulta, `id` sería la suya.
        openChargeCodes: sql<number>`(SELECT count(*)::int FROM catalog.charge_codes cc
          WHERE cc.project_id = "catalog"."projects"."id" AND cc.status = 'open'
            AND cc.deleted_at IS NULL)`,
        members: sql<number>`(SELECT count(*)::int FROM catalog.project_members pm
          WHERE pm.project_id = "catalog"."projects"."id")`,
        closedUpstream: externalProjects.closed,
      })
      .from(projects)
      .leftJoin(externalRefs, projectRefJoin)
      .leftJoin(
        externalProjects,
        and(
          eq(externalProjects.system, externalRefs.system),
          eq(externalProjects.externalId, externalRefs.externalId),
        ),
      )
      .orderBy(asc(projects.name));
    return rows.map((r) => ({
      project: {
        id: r.id as ProjectId,
        clientId: r.clientId as ClientId,
        name: r.name,
        externalId: r.externalId,
        archivedAt: r.archivedAt,
      },
      openChargeCodes: r.openChargeCodes,
      members: r.members,
      closedUpstream: r.closedUpstream ?? false,
    }));
  };

  const externalProjectsQuery = (externalId?: string) =>
    db
      .select({
        externalId: externalProjects.externalId,
        name: externalProjects.name,
        identifier: externalProjects.identifier,
        lastSeenAt: externalProjects.lastSeenAt,
        dismissedAt: externalProjects.dismissedAt,
        lastHoursOn: externalProjects.lastHoursOn,
        closed: externalProjects.closed,
        hasChildren: externalProjects.hasChildren,
        projectId: externalRefs.entityId,
      })
      .from(externalProjects)
      .leftJoin(
        externalRefs,
        and(
          eq(externalRefs.externalId, externalProjects.externalId),
          eq(externalRefs.system, externalProjects.system),
          eq(externalRefs.kind, PROJECT_REF.kind),
        ),
      )
      .where(
        and(
          eq(externalProjects.system, SYSTEM),
          externalId === undefined ? undefined : eq(externalProjects.externalId, externalId),
        ),
      )
      .orderBy(asc(externalProjects.name));

  const toExternal = (r: Awaited<ReturnType<typeof externalProjectsQuery>>[number]) =>
    ({
      ...r,
      projectId: r.projectId as ProjectId | null,
      lastHoursOn: r.lastHoursOn as Day | null,
    }) satisfies ExternalProject;

  const chargeCodeWithRef = async (id: string): Promise<ChargeCode> => {
    const [row] = await db
      .select({ cc: chargeCodes, externalId: externalRefs.externalId })
      .from(chargeCodes)
      .innerJoin(externalRefs, taskRefJoin)
      .where(eq(chargeCodes.id, id));
    if (!row) throw new Error(`La partida ${id} no existe`);
    return toChargeCode(row.cc, row.externalId);
  };

  return {
    async listClients() {
      const rows = await db
        .select({
          client: clients,
          activeProjects: sql<number>`(SELECT count(*)::int FROM catalog.projects p
            WHERE p.client_id = "catalog"."clients"."id" AND p.archived_at IS NULL)`,
        })
        .from(clients)
        // Los archivados al final (visual-direction § Catálogo).
        .orderBy(sql`${clients.archivedAt} IS NOT NULL`, asc(clients.name));
      return rows.map((r) => ({ client: toClient(r.client), activeProjects: r.activeProjects }));
    },
    async getClient(id) {
      const [row] = await db.select().from(clients).where(eq(clients.id, id));
      return row ? toClient(row) : null;
    },
    async insertClient(client) {
      return db
        .insert(clients)
        .values({ id: client.id, name: client.name, internal: client.internal })
        .then(
          () => true,
          (e: unknown) => {
            if (isUniqueViolation(e)) return false;
            throw e;
          },
        );
    },
    async renameClient(id, name) {
      return db
        .update(clients)
        .set({ name })
        .where(eq(clients.id, id))
        .then(
          () => true,
          (e: unknown) => {
            if (isUniqueViolation(e)) return false;
            throw e;
          },
        );
    },
    async setClientArchived(id, at) {
      await db.update(clients).set({ archivedAt: at }).where(eq(clients.id, id));
    },
    activeProjectsOf,

    listProjects,
    async getProject(id) {
      const [row] = await db
        .select({ p: projects, externalId: externalRefs.externalId })
        .from(projects)
        .leftJoin(externalRefs, projectRefJoin)
        .where(eq(projects.id, id));
      return row
        ? {
            id: row.p.id as ProjectId,
            clientId: row.p.clientId as ClientId,
            name: row.p.name,
            externalId: row.externalId,
            archivedAt: row.p.archivedAt,
          }
        : null;
    },
    async insertProject(project) {
      return db
        .transaction(async (tx) => {
          await tx.insert(projects).values({
            id: project.id,
            clientId: project.clientId,
            name: project.name,
            archivedAt: project.archivedAt,
          });
          await tx.insert(externalRefs).values({
            id: newId(),
            ...PROJECT_REF,
            entityId: project.id,
            system: SYSTEM,
            externalId: project.externalId,
          });
        })
        .then(
          () => true,
          (e: unknown) => {
            if (isUniqueViolation(e)) return false;
            throw e;
          },
        );
    },
    async updateProject(id, change) {
      await db.update(projects).set(change).where(eq(projects.id, id));
    },
    async linkedProjects() {
      return (await listProjects())
        .map((s) => s.project)
        .filter((p): p is Project & { externalId: string } => p.externalId !== null);
    },
    async listExternalProjects() {
      return (await externalProjectsQuery()).map(toExternal);
    },
    async getExternalProject(externalId) {
      const [row] = await externalProjectsQuery(externalId);
      return row ? toExternal(row) : null;
    },
    async setExternalProjectDismissed(externalId, at) {
      await db
        .update(externalProjects)
        .set({ dismissedAt: at })
        .where(
          and(eq(externalProjects.system, SYSTEM), eq(externalProjects.externalId, externalId)),
        );
    },
    async countUndecided(today) {
      const rows = await externalProjectsQuery();
      return rows.map(toExternal).filter((p) => isUndecided(p, today)).length;
    },

    async upsertExternalProjects(list, at) {
      if (list.length === 0) return;
      await db
        .insert(externalProjects)
        .values(
          list.map((p) => ({
            system: SYSTEM,
            externalId: p.externalId,
            name: p.name,
            identifier: p.identifier,
            lastSeenAt: at,
            closed: p.closed,
            hasChildren: p.hasChildren,
          })),
        )
        .onConflictDoUpdate({
          target: [externalProjects.system, externalProjects.externalId],
          set: {
            name: sql`excluded.name`,
            identifier: sql`excluded.identifier`,
            lastSeenAt: sql`excluded.last_seen_at`,
            closed: sql`excluded.closed`,
            hasChildren: sql`excluded.has_children`,
          },
        });
    },
    async recordRecentHours(lastByProject) {
      for (const [externalId, day] of lastByProject) {
        await db
          .update(externalProjects)
          .set({
            lastHoursOn: sql`greatest(coalesce(${externalProjects.lastHoursOn}, ${day}::date), ${day}::date)`,
          })
          .where(
            and(eq(externalProjects.system, SYSTEM), eq(externalProjects.externalId, externalId)),
          );
      }
    },
    async pruneExternalProjects(before) {
      const linked = db
        .select({ id: externalRefs.externalId })
        .from(externalRefs)
        .where(and(eq(externalRefs.system, SYSTEM), eq(externalRefs.kind, PROJECT_REF.kind)));
      const rows = await db
        .delete(externalProjects)
        .where(
          and(
            eq(externalProjects.system, SYSTEM),
            lt(externalProjects.lastSeenAt, before),
            notInArray(externalProjects.externalId, linked),
          ),
        )
        .returning({ id: externalProjects.externalId });
      return rows.length;
    },
    async memberUsersOf(projectId) {
      const rows = await db
        .select({ u: projectMembers.externalUser })
        .from(projectMembers)
        .where(eq(projectMembers.projectId, projectId));
      return rows.map((r) => r.u);
    },
    async replaceMembers(projectId, members, at) {
      await db.transaction(async (tx) => {
        const users = members.map((m) => m.externalUser);
        await tx
          .delete(projectMembers)
          .where(
            and(
              eq(projectMembers.projectId, projectId),
              users.length > 0 ? notInArray(projectMembers.externalUser, users) : undefined,
            ),
          );
        if (members.length === 0) return;
        await tx
          .insert(projectMembers)
          .values(
            members.map((m) => ({
              projectId,
              externalUser: m.externalUser,
              personId: m.personId,
              syncedAt: at,
            })),
          )
          .onConflictDoUpdate({
            target: [projectMembers.projectId, projectMembers.externalUser],
            set: { personId: sql`excluded.person_id`, syncedAt: sql`excluded.synced_at` },
          });
      });
    },
    async liveChargeCodesOf(projectId) {
      const rows = await db
        .select({ cc: chargeCodes, externalId: externalRefs.externalId })
        .from(chargeCodes)
        .innerJoin(externalRefs, taskRefJoin)
        .where(and(eq(chargeCodes.projectId, projectId), isNull(chargeCodes.deletedAt)));
      return rows.map((r) => toChargeCode(r.cc, r.externalId));
    },
    async chargeCodesDeletedSince(since) {
      const rows = await db
        .select({ cc: chargeCodes, externalId: externalRefs.externalId })
        .from(chargeCodes)
        .innerJoin(externalRefs, taskRefJoin)
        .where(gte(chargeCodes.deletedAt, since));
      return rows.map((r) => toChargeCode(r.cc, r.externalId));
    },
    async upsertChargeCodes(projectId, tasks, at) {
      if (tasks.length === 0) return [];
      return db.transaction(async (tx) => {
        const ids = tasks.map((t) => t.externalId);
        const existing = await tx
          .select({ cc: chargeCodes, externalId: externalRefs.externalId })
          .from(chargeCodes)
          .innerJoin(externalRefs, taskRefJoin)
          .where(inArray(externalRefs.externalId, ids));
        const byExternal = new Map(existing.map((r) => [r.externalId, r.cc]));
        const changes: ChargeCodeChange[] = [];
        for (const task of tasks) {
          const values = {
            projectId,
            name: task.name,
            status: task.closed ? "closed" : "open",
            assigneeExternalUser: task.assigneeExternalUser,
            estimatedHours: task.estimatedHours,
            syncedAt: at,
            deletedAt: null,
          };
          const row = byExternal.get(task.externalId);
          if (row && sameTask(row, projectId, task)) {
            await tx.update(chargeCodes).set({ syncedAt: at }).where(eq(chargeCodes.id, row.id));
            continue;
          }
          if (row) {
            const [after] = await tx
              .update(chargeCodes)
              .set(values)
              .where(eq(chargeCodes.id, row.id))
              .returning();
            if (!after) throw new Error(`La partida ${row.id} desapareció`);
            changes.push({
              before: toChargeCode(row, task.externalId),
              after: toChargeCode(after, task.externalId),
            });
            continue;
          }
          const id = newId<"ChargeCode">();
          const [after] = await tx
            .insert(chargeCodes)
            .values({ id, ...values })
            .returning();
          await tx.insert(externalRefs).values({
            id: newId(),
            ...TASK_REF,
            entityId: id,
            system: SYSTEM,
            externalId: task.externalId,
          });
          if (!after) throw new Error("La partida no se insertó");
          changes.push({ before: null, after: toChargeCode(after, task.externalId) });
        }
        return changes;
      });
    },
    async markChargeCodeDeleted(id, at) {
      await db
        .update(chargeCodes)
        .set({ deletedAt: at, syncedAt: at })
        .where(and(eq(chargeCodes.id, id), isNull(chargeCodes.deletedAt)));
      return chargeCodeWithRef(id);
    },
    async setWorkItemError(chargeCodeId, error) {
      const rows = await db
        .update(workItems)
        .set({ chargeCodeError: error })
        .where(
          and(
            eq(workItems.chargeCodeId, chargeCodeId),
            or(isNull(workItems.chargeCodeError), ne(workItems.chargeCodeError, "conflict")),
            error === null
              ? sql`${workItems.chargeCodeError} IS NOT NULL`
              : sql`${workItems.chargeCodeError} IS DISTINCT FROM ${error}`,
          ),
        )
        .returning({ id: workItems.id });
      return rows.length;
    },
    async syncTimeEntries(projectId, entries, range, at) {
      return db.transaction(async (tx) => {
        const taskIds = [...new Set(entries.flatMap((e) => e.taskExternalId ?? []))];
        const refs =
          taskIds.length === 0
            ? []
            : await tx
                .select({ externalId: externalRefs.externalId, id: externalRefs.entityId })
                .from(externalRefs)
                .where(
                  and(
                    eq(externalRefs.system, SYSTEM),
                    eq(externalRefs.kind, TASK_REF.kind),
                    inArray(externalRefs.externalId, taskIds),
                  ),
                );
        const chargeCodeOf = new Map(refs.map((r) => [r.externalId, r.id]));
        if (entries.length > 0) {
          await tx
            .insert(projectTimeEntries)
            .values(
              entries.map((e) => ({
                externalId: e.externalId,
                projectId,
                chargeCodeId: e.taskExternalId
                  ? (chargeCodeOf.get(e.taskExternalId) ?? null)
                  : null,
                personId: e.personId,
                externalUser: e.externalUser,
                day: e.day,
                hours: e.hours,
                syncedAt: at,
              })),
            )
            .onConflictDoUpdate({
              target: projectTimeEntries.externalId,
              set: {
                projectId: sql`excluded.project_id`,
                chargeCodeId: sql`excluded.charge_code_id`,
                personId: sql`excluded.person_id`,
                externalUser: sql`excluded.external_user`,
                day: sql`excluded.day`,
                hours: sql`excluded.hours`,
                syncedAt: sql`excluded.synced_at`,
                deletedAt: null,
              },
            });
        }
        if (!range.complete) return { written: entries.length, deleted: 0 };
        const seen = entries.map((e) => e.externalId);
        const deleted = await tx
          .update(projectTimeEntries)
          .set({ deletedAt: at })
          .where(
            and(
              eq(projectTimeEntries.projectId, projectId),
              gte(projectTimeEntries.day, range.from),
              lte(projectTimeEntries.day, range.to as Day),
              isNull(projectTimeEntries.deletedAt),
              seen.length > 0 ? notInArray(projectTimeEntries.externalId, seen) : undefined,
            ),
          )
          .returning({ id: projectTimeEntries.externalId });
        return { written: entries.length, deleted: deleted.length };
      });
    },
  };
};
