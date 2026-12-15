// Traductor de la API REST de Redmine al idioma de Forge (04 § ACL de Redmine). Lista blanca de
// campos (D4): de las tareas solo el asunto, el estado, el asignado y las horas estimadas; nunca la
// descripción ni los comentarios de las horas.
import { z } from "zod";
import type {
  TrackerProject,
  TrackerTimeEntry,
  UpstreamTask,
} from "../../modules/catalog/index.ts";
import type { TrackerAccount } from "../../modules/identity/index.ts";
import type { TrackerEntry } from "../../modules/timesheets/index.ts";
import { type Day, err, ok, parseDay, type Result } from "../../shared/kernel/index.ts";

export type TranslateError = { readonly kind: "invalid_format"; readonly reason: string };

const ref = z.object({ id: z.number().int() });

const paging = {
  total_count: z.number().int().nonnegative().optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().optional(),
};

const fail = (what: string, error: z.ZodError): Result<never, TranslateError> =>
  err({
    kind: "invalid_format",
    reason: `Redmine ${what}: ${error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ")}`,
  });

// ── /users/current.json ──────────────────────────────────────────────────────────────────────
const currentUser = z.object({
  user: z.object({
    id: z.number().int().positive(),
    login: z.string(),
    // Redmine no lo devuelve si la cuenta lo oculta y quien pregunta no es admin.
    mail: z.string().optional(),
  }),
});

export const translateCurrentUser = (body: unknown): Result<TrackerAccount, TranslateError> => {
  const parsed = currentUser.safeParse(body);
  if (!parsed.success) return fail("users/current", parsed.error);
  const { id, login, mail } = parsed.data.user;
  return ok({ userId: id, login, email: mail ?? "" });
};

// ── Listados paginados ───────────────────────────────────────────────────────────────────────
export interface Page<T> {
  readonly items: T[];
  readonly totalCount: number;
  /** Elementos de la página tal como llegaron (los descartados también cuentan para avanzar). */
  readonly received: number;
}

// `status`: 1 activo, 5 cerrado (sin horas nuevas), 9 archivado; sin él, activo (D149).
const ACTIVE = 1;
const project = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  identifier: z.string(),
  status: z.number().int().optional(),
  parent: ref.optional(),
});

export const translateProjects = (body: unknown): Result<Page<TrackerProject>, TranslateError> => {
  const parsed = z.object({ projects: z.array(project), ...paging }).safeParse(body);
  if (!parsed.success) return fail("projects", parsed.error);
  const items = parsed.data.projects.map((p) => ({
    externalId: String(p.id),
    name: p.name,
    identifier: p.identifier,
    parentExternalId: p.parent ? String(p.parent.id) : null,
    closed: p.status !== undefined && p.status !== ACTIVE,
  }));
  return ok({ items, totalCount: parsed.data.total_count ?? items.length, received: items.length });
};

// Un miembro es un usuario o un grupo: los grupos no son personas.
const membership = z.object({ user: ref.optional(), group: ref.optional() });

export const translateMemberships = (body: unknown): Result<Page<string>, TranslateError> => {
  const parsed = z.object({ memberships: z.array(membership), ...paging }).safeParse(body);
  if (!parsed.success) return fail("memberships", parsed.error);
  const rows = parsed.data.memberships;
  return ok({
    items: rows.flatMap((m) => (m.user ? [String(m.user.id)] : [])),
    totalCount: parsed.data.total_count ?? rows.length,
    received: rows.length,
  });
};

const issue = z.object({
  id: z.number().int().positive(),
  project: ref,
  status: z.object({ id: z.number().int(), is_closed: z.boolean().optional() }),
  assigned_to: ref.optional(),
  subject: z.string(),
  estimated_hours: z.number().nonnegative().nullable().optional(),
});

/** Estados cerrados (`/issue_statuses.json`), para un Redmine que no trae `status.is_closed`. */
export type ClosedStatuses = ReadonlySet<number>;

const toTask = (i: z.infer<typeof issue>, closed: ClosedStatuses): UpstreamTask => ({
  externalId: String(i.id),
  projectExternalId: String(i.project.id),
  name: i.subject,
  closed: i.status.is_closed ?? closed.has(i.status.id),
  assigneeExternalUser: i.assigned_to ? String(i.assigned_to.id) : null,
  estimatedHours:
    i.estimated_hours === null || i.estimated_hours === undefined
      ? null
      : String(i.estimated_hours),
});

/** Si alguna tarea necesita la lista de estados cerrados para saber si está cerrada. */
export const needsStatuses = (body: unknown): boolean => {
  const issues = (body as { issues?: unknown; issue?: unknown }) ?? {};
  const list = Array.isArray(issues.issues) ? issues.issues : issues.issue ? [issues.issue] : [];
  return list.some(
    (i) => typeof (i as { status?: { is_closed?: unknown } })?.status?.is_closed !== "boolean",
  );
};

export const translateIssues = (
  body: unknown,
  closed: ClosedStatuses,
): Result<Page<UpstreamTask>, TranslateError> => {
  const parsed = z.object({ issues: z.array(issue), ...paging }).safeParse(body);
  if (!parsed.success) return fail("issues", parsed.error);
  const rows = parsed.data.issues;
  return ok({
    items: rows.map((i) => toTask(i, closed)),
    totalCount: parsed.data.total_count ?? rows.length,
    received: rows.length,
  });
};

export const translateIssue = (
  body: unknown,
  closed: ClosedStatuses,
): Result<UpstreamTask, TranslateError> => {
  const parsed = z.object({ issue }).safeParse(body);
  if (!parsed.success) return fail("issue", parsed.error);
  return ok(toTask(parsed.data.issue, closed));
};

// La instancia de Hiberus (Redmine < 5.1) solo pone `is_closed` en los estados cerrados: sin la
// clave, el estado está abierto (sonda R08, docs/research/redmine-probes.md).
const statuses = z.object({
  issue_statuses: z.array(z.object({ id: z.number().int(), is_closed: z.boolean().optional() })),
});

export const translateStatuses = (body: unknown): Result<ClosedStatuses, TranslateError> => {
  const parsed = statuses.safeParse(body);
  if (!parsed.success) return fail("issue_statuses", parsed.error);
  return ok(
    new Set(parsed.data.issue_statuses.filter((s) => s.is_closed === true).map((s) => s.id)),
  );
};

const timeEntry = z.object({
  id: z.number().int().positive(),
  project: ref,
  issue: ref.optional(),
  user: ref,
  hours: z.number(),
  spent_on: z.string(),
});

export const translateTimeEntries = (
  body: unknown,
): Result<Page<TrackerTimeEntry>, TranslateError> => {
  const parsed = z.object({ time_entries: z.array(timeEntry), ...paging }).safeParse(body);
  if (!parsed.success) return fail("time_entries", parsed.error);
  const rows = parsed.data.time_entries;
  const items: TrackerTimeEntry[] = [];
  for (const e of rows) {
    const day = parseDay(e.spent_on);
    if (!day)
      return err({
        kind: "invalid_format",
        reason: `Redmine time_entries: spent_on ${e.spent_on}`,
      });
    items.push({
      externalId: String(e.id),
      projectExternalId: String(e.project.id),
      taskExternalId: e.issue ? String(e.issue.id) : null,
      externalUser: String(e.user.id),
      day: day as Day,
      hours: e.hours.toFixed(2),
    });
  }
  return ok({ items, totalCount: parsed.data.total_count ?? rows.length, received: rows.length });
};

// ── Escritura de horas (P2.4a2, D160) ─────────────────────────────────────────────────────────
// Del comentario solo se mira si empieza por la marca de Forge: nunca se guarda ni se devuelve.
const ownEntry = timeEntry.extend({ comments: z.string().nullable().optional() });

export const translateOwnEntries = (
  body: unknown,
  marker: string,
): Result<Page<TrackerEntry>, TranslateError> => {
  const parsed = z.object({ time_entries: z.array(ownEntry), ...paging }).safeParse(body);
  if (!parsed.success) return fail("time_entries", parsed.error);
  const rows = parsed.data.time_entries;
  return ok({
    items: rows.map((e) => ({
      externalId: String(e.id),
      taskExternalId: e.issue ? String(e.issue.id) : null,
      hours: e.hours,
      forge: (e.comments ?? "").startsWith(marker),
    })),
    totalCount: parsed.data.total_count ?? rows.length,
    received: rows.length,
  });
};

/** Respuesta de `POST /time_entries.json` (201): el id de la entrada creada. */
export const translateCreatedEntry = (body: unknown): Result<string, TranslateError> => {
  const parsed = z
    .object({ time_entry: z.object({ id: z.number().int().positive() }) })
    .safeParse(body);
  if (!parsed.success) return fail("time_entry", parsed.error);
  return ok(String(parsed.data.time_entry.id));
};

/** Motivo de un 422 (`{"errors": ["Issue is invalid"]}`): mensajes de validación de Redmine. */
export const validationReason = (body: unknown): string | null => {
  const parsed = z.object({ errors: z.array(z.string()).min(1) }).safeParse(body);
  return parsed.success ? parsed.data.errors.join("; ") : null;
};
