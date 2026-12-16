import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { catalogSchema } from "../../../../shared/db/schemas.ts";

const tz = { withTimezone: true } as const;

/** Clientes de Forge (D86): nombre único sin distinguir mayúsculas; el interno no se archiva. */
export const clients = catalogSchema.table(
  "clients",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    aliases: text("aliases").array().notNull().default(sql`'{}'::text[]`),
    internal: boolean("internal").notNull().default(false),
    archivedAt: timestamp("archived_at", tz),
  },
  (t) => [uniqueIndex("clients_name_key").on(sql`lower(${t.name})`)],
);

export const projects = catalogSchema.table(
  "projects",
  {
    id: uuid("id").primaryKey(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id),
    name: text("name").notNull(),
    aliases: text("aliases").array().notNull().default(sql`'{}'::text[]`),
    archivedAt: timestamp("archived_at", tz),
  },
  (t) => [index("projects_client_idx").on(t.clientId)],
);

/**
 * Proyectos del gestor de tareas que ve alguna clave (D23): candidatos hasta darlos de alta o
 * descartarlos (D147). El enlace con `projects` va por `external_refs`.
 */
export const externalProjects = catalogSchema.table(
  "external_projects",
  {
    system: text("system").notNull(),
    externalId: text("external_id").notNull(),
    name: text("name").notNull(),
    identifier: text("identifier").notNull(),
    lastSeenAt: timestamp("last_seen_at", tz).notNull(),
    dismissedAt: timestamp("dismissed_at", tz),
    /** Último día con horas de alguien con clave en Forge (D148). */
    lastHoursOn: date("last_hours_on", { mode: "string" }),
    /** Cerrado en el gestor: no admite horas nuevas (D149). */
    closed: boolean("closed").notNull().default(false),
    /** Agrupa subproyectos: no se ofrece como candidato (D149). */
    hasChildren: boolean("has_children").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.system, t.externalId] })],
);

/** Repositorio canónico (`github.com/org/repo`). Lo crea quien lo ve primero (D116, D118). */
export const repositories = catalogSchema.table("repositories", {
  id: uuid("id").primaryKey(),
  githubId: bigint("github_id", { mode: "number" }).unique(),
  canonical: text("canonical").notNull().unique(),
  aliases: text("aliases").array().notNull().default(sql`'{}'::text[]`),
  defaultBranch: text("default_branch"),
  /** `public`, `private` o `internal`; nulo = aún no se leyó. En los públicos no se comenta (D177). */
  visibility: text("visibility"),
  /** Hasta cuándo se leyeron sus issues (cursor de `catalog.syncGithub`); nulo = nunca, lectura entera. */
  issuesSyncedAt: timestamp("issues_synced_at", tz),
  /** Hasta cuándo se leyeron sus PRs; nulo = desde la instalación de la App (D75). */
  changeRequestsSyncedAt: timestamp("change_requests_synced_at", tz),
});

/** Copia de los miembros de cada proyecto (D52, D119): lo que el gestor ya no devuelve se borra. */
export const projectMembers = catalogSchema.table(
  "project_members",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    externalUser: text("external_user").notNull(),
    personId: uuid("person_id"),
    syncedAt: timestamp("synced_at", tz).notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.externalUser] })],
);

/** Partidas: tareas del gestor (D46, D85), con horas estimadas (D90); borrada, movida o cerrada: D119. */
export const chargeCodes = catalogSchema.table(
  "charge_codes",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    name: text("name").notNull(),
    status: text("status").notNull(),
    assigneeExternalUser: text("assignee_external_user"),
    estimatedHours: numeric("estimated_hours", { precision: 8, scale: 2 }),
    syncedAt: timestamp("synced_at", tz).notNull(),
    deletedAt: timestamp("deleted_at", tz),
  },
  (t) => [
    index("charge_codes_project_idx").on(t.projectId),
    check("charge_codes_status_check", sql`${t.status} IN ('open', 'closed')`),
  ],
);

/** Unidad de trabajo (issue de GitHub, D88). P2.3c la sincroniza; hasta entonces, alta manual. */
export const workItems = catalogSchema.table(
  "work_items",
  {
    id: uuid("id").primaryKey(),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    state: text("state").notNull(),
    chargeCodeId: uuid("charge_code_id").references(() => chargeCodes.id),
    chargeCodeError: text("charge_code_error"),
    /** Valor del campo «Redmine» (id de la tarea) tal como está en GitHub; nulo = vacío o en conflicto (D67). */
    chargeCodeRef: text("charge_code_ref"),
    type: text("type"),
    labels: text("labels").array().notNull().default(sql`'{}'::text[]`),
    closedAt: timestamp("closed_at", tz),
    stateReason: text("state_reason"),
    deletedAt: timestamp("deleted_at", tz),
    updatedAt: timestamp("updated_at", tz).notNull(),
  },
  (t) => [
    unique("work_items_repository_number_key").on(t.repositoryId, t.number),
    index("work_items_charge_code_idx").on(t.chargeCodeId),
    check(
      "work_items_charge_code_error_check",
      sql`${t.chargeCodeError} IN ('not_found', 'closed', 'unknown_project', 'conflict')`,
    ),
  ],
);

/**
 * Ramas vinculadas a una issue (`linkedBranches`). El número al principio de la rama no se guarda:
 * se calcula al imputar (05). No se borra nunca: una rama renombrada añade fila (D118). P2.3c la
 * sincroniza.
 */
export const workItemBranches = catalogSchema.table(
  "work_item_branches",
  {
    workItemId: uuid("work_item_id")
      .notNull()
      .references(() => workItems.id),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id),
    branch: text("branch").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workItemId, t.repositoryId, t.branch] }),
    index("work_item_branches_branch_idx").on(t.repositoryId, t.branch),
  ],
);

/** Creación de cada rama, del webhook `create`: única fuente de la fecha; se inserta si no existe (D122). */
export const branches = catalogSchema.table(
  "branches",
  {
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", tz).notNull(),
  },
  (t) => [primaryKey({ columns: [t.repositoryId, t.name] })],
);

/** Reaperturas de una issue, de su *timeline*: la sincronización las reconstruye (D90, D121). */
export const workItemEvents = catalogSchema.table(
  "work_item_events",
  {
    workItemId: uuid("work_item_id")
      .notNull()
      .references(() => workItems.id),
    externalId: text("external_id").notNull(),
    kind: text("kind").notNull(),
    at: timestamp("at", tz).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workItemId, t.externalId] }),
    check("work_item_events_kind_check", sql`${t.kind} IN ('reopened')`),
  ],
);

/** Webhooks ya recibidos, por `X-GitHub-Delivery` (D121); se olvidan pasados unos días. */
export const webhookDeliveries = catalogSchema.table(
  "webhook_deliveries",
  {
    deliveryId: text("delivery_id").primaryKey(),
    event: text("event").notNull(),
    receivedAt: timestamp("received_at", tz).notNull(),
  },
  (t) => [index("webhook_deliveries_received_idx").on(t.receivedAt)],
);

/** Vínculo de una entidad del catálogo con un sistema externo; `meta` es opaco (03, 07). */
export const externalRefs = catalogSchema.table(
  "external_refs",
  {
    id: uuid("id").primaryKey(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    system: text("system").notNull(),
    kind: text("kind").notNull(),
    externalId: text("external_id").notNull(),
    meta: jsonb("meta"),
  },
  (t) => [
    unique("external_refs_system_kind_external_id_key").on(t.system, t.kind, t.externalId),
    index("external_refs_entity_idx").on(t.entityType, t.entityId),
  ],
);

/** Horas de todo el proyecto en el gestor (D52), por su id externo. Las lee timesheets (D116). */
export const projectTimeEntries = catalogSchema.table(
  "project_time_entries",
  {
    externalId: text("external_id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    chargeCodeId: uuid("charge_code_id").references(() => chargeCodes.id),
    personId: uuid("person_id"),
    externalUser: text("external_user").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    hours: numeric("hours", { precision: 6, scale: 2 }).notNull(),
    syncedAt: timestamp("synced_at", tz).notNull(),
    deletedAt: timestamp("deleted_at", tz),
  },
  (t) => [index("project_time_entries_project_day_idx").on(t.projectId, t.day)],
);

/**
 * PRs creadas tras instalar la App (D75), con sus señales de resultado (D90). `head_integration`:
 * la rama head es de integración (05 § ramas de integración) y la PR no suma uso por rama; se
 * recalcula cuando una rama entra o sale.
 */
export const changeRequests = catalogSchema.table(
  "change_requests",
  {
    id: uuid("id").primaryKey(),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    headBranch: text("head_branch").notNull(),
    baseBranch: text("base_branch").notNull(),
    headSha: text("head_sha").notNull(),
    headIntegration: boolean("head_integration").notNull().default(false),
    state: text("state").notNull(),
    createdAt: timestamp("created_at", tz).notNull(),
    readyAt: timestamp("ready_at", tz),
    mergedAt: timestamp("merged_at", tz),
    closedAt: timestamp("closed_at", tz),
    additions: integer("additions"),
    deletions: integer("deletions"),
    changedFiles: integer("changed_files"),
    commits: integer("commits"),
    updatedAt: timestamp("updated_at", tz).notNull(),
  },
  (t) => [
    unique("change_requests_repository_number_key").on(t.repositoryId, t.number),
    index("change_requests_head_idx").on(t.repositoryId, t.headBranch),
    check("change_requests_state_check", sql`${t.state} IN ('open', 'draft', 'merged', 'closed')`),
  ],
);

/** Revisiones de una PR: solo metadatos, nunca el cuerpo (D4, D90). */
export const changeRequestReviews = catalogSchema.table(
  "change_request_reviews",
  {
    changeRequestId: uuid("change_request_id")
      .notNull()
      .references(() => changeRequests.id),
    externalId: text("external_id").notNull(),
    state: text("state").notNull(),
    byBot: boolean("by_bot").notNull(),
    commitSha: text("commit_sha"),
    submittedAt: timestamp("submitted_at", tz).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.changeRequestId, t.externalId] }),
    check(
      "change_request_reviews_state_check",
      sql`${t.state} IN ('approved', 'changes_requested', 'commented', 'dismissed')`,
    ),
  ],
);

/**
 * CI de cada head de la PR (D90): check suites de apps que no son Actions y workflow runs, uno por
 * intento. Se guardan con la PR porque un SHA puede ser head de varias. Nunca se borran: una head
 * anterior en rojo sigue contando.
 */
export const changeRequestChecks = catalogSchema.table(
  "change_request_checks",
  {
    changeRequestId: uuid("change_request_id")
      .notNull()
      .references(() => changeRequests.id),
    headSha: text("head_sha").notNull(),
    kind: text("kind").notNull(),
    externalId: text("external_id").notNull(),
    name: text("name").notNull(),
    conclusion: text("conclusion").notNull(),
    attempt: integer("attempt").notNull(),
    completedAt: timestamp("completed_at", tz).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.changeRequestId, t.kind, t.externalId, t.attempt] }),
    check("change_request_checks_kind_check", sql`${t.kind} IN ('check_suite', 'workflow_run')`),
  ],
);

/** Issues que cierra la PR (`closingIssuesReferences`); se reescriben en cada lectura. */
export const changeRequestWorkItems = catalogSchema.table(
  "change_request_work_items",
  {
    changeRequestId: uuid("change_request_id")
      .notNull()
      .references(() => changeRequests.id),
    workItemId: uuid("work_item_id")
      .notNull()
      .references(() => workItems.id),
  },
  (t) => [
    primaryKey({ columns: [t.changeRequestId, t.workItemId] }),
    index("change_request_work_items_work_item_idx").on(t.workItemId),
  ],
);
