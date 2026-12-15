import { Hono } from "hono";
import { z } from "zod";
import { parseJsonBody } from "../../../../shared/http/body.ts";
import { problem } from "../../../../shared/http/problem.ts";
import type { ResyncProgress, TeamHealthService } from "../../application/team-health.ts";
import type { AuthenticatedEnv } from "./http.ts";

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

/** `ResyncRequestProgress` del contrato: lo devuelven este POST y `GET /admin/health`. */
export const resyncView = (r: ResyncProgress) => ({
  id: r.id,
  toolKind: r.toolKind,
  toolVersion: r.toolVersion,
  since: r.since,
  minCliVersion: r.minCliVersion,
  reason: r.reason,
  requestedBy: r.requestedByName,
  requestedAt: r.requestedAt.toISOString(),
  done: r.done,
  total: r.total,
  missing: r.missing.map((m) => ({
    deviceId: m.deviceId,
    deviceLabel: m.deviceLabel,
    personName: m.personName,
    state: m.state,
    deliveredAt: iso(m.deliveredAt),
  })),
});

const resyncInput = z.object({
  toolKind: z.string().regex(/^[a-z][a-z0-9_]*$/),
  toolVersion: z
    .string()
    .trim()
    .max(100)
    .nullish()
    .transform((v) => (v ? v : null)),
  since: z.iso.date(),
  minCliVersion: z.string().regex(/^\d+\.\d+\.\d+$/, "X.Y.Z"),
  reason: z.string().trim().min(1).max(500),
});

/** `POST /v1/admin/resync-requests` (manager, D104, D170). El rol lo exige `requireManager`. */
export const resyncRoutes = (team: TeamHealthService): Hono<AuthenticatedEnv> =>
  new Hono<AuthenticatedEnv>().post("/", async (c) => {
    const body = await parseJsonBody(c, resyncInput);
    if (!body.ok) return problem(c, 400, "Petición no válida", body.error.issues.join("; "));
    const { person } = c.var.current;
    const created = await team.requestResync({ id: person.id, name: person.name }, body.value);
    if (!created.ok) {
      return created.error === "not_rereadable"
        ? problem(c, 422, "No se puede releer", "Esta herramienta no guarda lo ya leído.")
        : problem(
            c,
            422,
            "Sin dispositivos",
            "Ningún dispositivo tiene esa herramienta y versión.",
          );
    }
    return c.json(resyncView(created.value), 201);
  });
