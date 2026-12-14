import { type Context, Hono } from "hono";
import { z } from "zod";
import { parseJsonBody } from "../../../../shared/http/body.ts";
import { problem } from "../../../../shared/http/problem.ts";
import type { RequestVariables } from "../../../../shared/http/request-context.ts";
import { type Day, type Id, parseId } from "../../../../shared/kernel/index.ts";
import type { ClientError, Clients } from "../../application/clients.ts";
import type { ClientSummary, ProjectSummary } from "../../application/ports.ts";
import type { ProjectError, Projects } from "../../application/projects.ts";
import type { ClientId } from "../../domain/client.ts";
import { type ExternalProject, hasRecentHours, type ProjectId } from "../../domain/project.ts";

/** Lo que estos adaptadores necesitan de la petición autenticada (lo pone `requirePerson`). */
type Env = { Variables: RequestVariables & { current: { person: { id: Id<"Person"> } } } };
type Ctx = Context<Env>;

const clientView = ({ client, activeProjects }: ClientSummary) => ({
  id: client.id,
  name: client.name,
  internal: client.internal,
  archived: client.archivedAt !== null,
  projects: activeProjects,
});

const projectView = ({ project, openChargeCodes, members, closedUpstream }: ProjectSummary) => ({
  id: project.id,
  clientId: project.clientId,
  name: project.name,
  redmineProjectId: project.externalId === null ? null : Number(project.externalId),
  archived: project.archivedAt !== null,
  redmineClosed: closedUpstream,
  openChargeCodes,
  members,
});

const candidateView = (p: ExternalProject, today: Day) => ({
  redmineProjectId: Number(p.externalId),
  name: p.name,
  identifier: p.identifier,
  lastSeenAt: p.lastSeenAt.toISOString(),
  dismissed: p.dismissedAt !== null,
  projectId: p.projectId,
  lastHoursOn: p.lastHoursOn,
  recentHours: hasRecentHours(p, today),
});

const clientError = (c: Ctx, error: ClientError) => {
  switch (error.kind) {
    case "not_found":
      return problem(c, 404, "Cliente no encontrado");
    case "invalid_name":
      return problem(c, 400, "Nombre no válido", "Entre 1 y 120 caracteres.");
    case "duplicate_name":
      return problem(c, 409, "Ya hay un cliente con ese nombre");
    case "internal_client":
      return problem(c, 422, "El cliente interno no se archiva");
    case "has_projects":
      return problem(
        c,
        409,
        "El cliente tiene proyectos",
        `Solo se archiva un cliente sin proyectos (tiene ${error.projects}).`,
      );
  }
};

const projectError = (c: Ctx, error: ProjectError) => {
  switch (error.kind) {
    case "not_found":
      return problem(c, 404, "Proyecto no encontrado");
    case "candidate_not_found":
      return problem(c, 404, "Proyecto de Redmine no encontrado", "Sincroniza y vuelve a probar.");
    case "already_linked":
      return problem(c, 409, "Ese proyecto de Redmine ya está dado de alta");
    case "client_not_found":
      return problem(c, 422, "Cliente no encontrado");
    case "client_archived":
      return problem(c, 422, "Cliente archivado", "Un cliente archivado no recibe proyectos.");
  }
};

const uuid = z.string().refine((v) => parseId(v) !== null, "uuid");
const redmineId = z.number().int().positive();

const newClient = z.object({ name: z.string().max(500) });
const clientChange = z
  .object({ name: z.string().max(500).optional(), archived: z.boolean().optional() })
  .refine((v) => v.name !== undefined || v.archived !== undefined, "name o archived");
const newProject = z.object({ redmineProjectId: redmineId, clientId: uuid });
const projectChange = z
  .object({ clientId: uuid.optional(), archived: z.boolean().optional() })
  .refine((v) => v.clientId !== undefined || v.archived !== undefined, "clientId o archived");
const candidateChange = z.object({ dismissed: z.boolean() });

const invalid = (c: Ctx, issues: readonly string[]) =>
  problem(c, 400, "Cuerpo no válido", issues.join("; "));

/** `GET/POST/PATCH /v1/clients` (manager, D86). */
export const clientRoutes = (clients: Clients): Hono<Env> =>
  new Hono<Env>()
    .get("/", async (c) => c.json({ items: (await clients.list()).map(clientView) }))
    .post("/", async (c) => {
      const body = await parseJsonBody(c, newClient);
      if (!body.ok) return invalid(c, body.error.issues);
      const result = await clients.create(body.value.name, c.var.current.person.id);
      return result.ok ? c.json(clientView(result.value), 201) : clientError(c, result.error);
    })
    .patch("/:id", async (c) => {
      const id = parseId<"Client">(c.req.param("id"));
      if (!id) return problem(c, 404, "Cliente no encontrado");
      const body = await parseJsonBody(c, clientChange);
      if (!body.ok) return invalid(c, body.error.issues);
      const { name, archived } = body.value;
      const result = await clients.update(
        id as ClientId,
        {
          ...(name === undefined ? {} : { name }),
          ...(archived === undefined ? {} : { archived }),
        },
        c.var.current.person.id,
      );
      return result.ok ? c.json(clientView(result.value)) : clientError(c, result.error);
    });

/**
 * `GET/POST/PATCH /v1/projects` (manager): alta de un candidato, cliente y archivo (D147). Un alta o
 * una recuperación piden sincronizar para traer ya sus tareas, miembros y horas.
 */
export const projectRoutes = (projects: Projects, requestSync: () => Promise<void>): Hono<Env> =>
  new Hono<Env>()
    .get("/", async (c) => c.json({ items: (await projects.list()).map(projectView) }))
    .post("/", async (c) => {
      const body = await parseJsonBody(c, newProject);
      if (!body.ok) return invalid(c, body.error.issues);
      const result = await projects.create(
        {
          externalId: String(body.value.redmineProjectId),
          clientId: body.value.clientId as ClientId,
        },
        c.var.current.person.id,
      );
      if (!result.ok) return projectError(c, result.error);
      await requestSync();
      return c.json(projectView(result.value), 201);
    })
    .patch("/:id", async (c) => {
      const id = parseId<"Project">(c.req.param("id"));
      if (!id) return problem(c, 404, "Proyecto no encontrado");
      const body = await parseJsonBody(c, projectChange);
      if (!body.ok) return invalid(c, body.error.issues);
      const { clientId, archived } = body.value;
      const result = await projects.update(
        id as ProjectId,
        {
          ...(clientId === undefined ? {} : { clientId: clientId as ClientId }),
          ...(archived === undefined ? {} : { archived }),
        },
        c.var.current.person.id,
      );
      if (!result.ok) return projectError(c, result.error);
      if (archived === false) await requestSync();
      return c.json(projectView(result.value));
    });

/**
 * `GET /v1/redmine/candidates`, `PATCH /v1/redmine/candidates/{id}` (descartar o recuperar, D147)
 * y `POST /v1/catalog/redmine-sync` (manager).
 */
export const redmineRoutes = (deps: {
  projects: Projects;
  today: () => Day;
  lastSyncAt: () => Promise<Date | null>;
  requestSync: () => Promise<void>;
}): { candidates: Hono<Env>; sync: Hono<Env> } => ({
  candidates: new Hono<Env>()
    .get("/", async (c) => {
      const [items, lastSyncAt] = await Promise.all([
        deps.projects.candidates(),
        deps.lastSyncAt(),
      ]);
      return c.json({
        lastSyncAt: lastSyncAt?.toISOString() ?? null,
        // Los ya dados de alta no son candidatos.
        items: items.filter((p) => p.projectId === null).map((p) => candidateView(p, deps.today())),
      });
    })
    .patch("/:id", async (c) => {
      const id = Number(c.req.param("id"));
      if (!Number.isSafeInteger(id) || id <= 0) {
        return problem(c, 404, "Proyecto de Redmine no encontrado");
      }
      const body = await parseJsonBody(c, candidateChange);
      if (!body.ok) return invalid(c, body.error.issues);
      const result = await deps.projects.dismissCandidate(
        String(id),
        body.value.dismissed,
        c.var.current.person.id,
      );
      return result.ok
        ? c.json(candidateView(result.value, deps.today()))
        : projectError(c, result.error);
    }),
  sync: new Hono<Env>().post("/", async (c) => {
    await deps.requestSync();
    return c.json({ status: "queued" as const }, 202);
  }),
});
