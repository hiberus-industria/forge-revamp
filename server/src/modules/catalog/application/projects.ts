import type { AuditRecorder } from "../../../shared/audit/index.ts";
import {
  type AsyncResult,
  type Clock,
  err,
  type Id,
  newId,
  ok,
} from "../../../shared/kernel/index.ts";
import type { ChargeCodeId } from "../domain/charge-code.ts";
import { type ClientId, canReceiveProjects } from "../domain/client.ts";
import { type ExternalProject, isOffered, type ProjectId } from "../domain/project.ts";
import type { CatalogRepository, ProjectSummary } from "./ports.ts";

interface Deps {
  readonly repository: CatalogRepository;
  readonly audit: AuditRecorder;
  readonly clock: Clock;
  /** Partidas que dejan de admitir imputación, o vuelven a admitirla, al archivar (D147). */
  readonly chargeCodesChanged: (ids: readonly ChargeCodeId[]) => Promise<void>;
}

type Actor = Id<"Person">;

export type ProjectError =
  | { readonly kind: "not_found" }
  | { readonly kind: "candidate_not_found" }
  | { readonly kind: "already_linked" }
  | { readonly kind: "client_not_found" }
  | { readonly kind: "client_archived" };

export interface Projects {
  list(): Promise<ProjectSummary[]>;
  /** Alta de un candidato con su cliente (D23, D86). */
  create(
    input: { externalId: string; clientId: ClientId },
    actor: Actor,
  ): AsyncResult<ProjectSummary, ProjectError>;
  /** Cambio de cliente y archivo/recuperación (F056, D147). */
  update(
    id: ProjectId,
    change: { clientId?: ClientId; archived?: boolean },
    actor: Actor,
  ): AsyncResult<ProjectSummary, ProjectError>;
  candidates(): Promise<ExternalProject[]>;
  /** Descarta un candidato o lo recupera (D147). */
  dismissCandidate(
    externalId: string,
    dismissed: boolean,
    actor: Actor,
  ): AsyncResult<ExternalProject, ProjectError>;
}

const ENTITY = "project";

export const projects = ({ repository, audit, clock, chargeCodesChanged }: Deps): Projects => {
  const summary = async (id: ProjectId): AsyncResult<ProjectSummary, ProjectError> => {
    const found = (await repository.listProjects()).find((p) => p.project.id === id);
    return found ? ok(found) : err({ kind: "not_found" });
  };
  const usableClient = async (id: ClientId): AsyncResult<void, ProjectError> => {
    const client = await repository.getClient(id);
    if (!client) return err({ kind: "client_not_found" });
    return canReceiveProjects(client);
  };
  return {
    list: () => repository.listProjects(),
    async create({ externalId, clientId }, actor) {
      const candidate = await repository.getExternalProject(externalId);
      if (!candidate) return err({ kind: "candidate_not_found" });
      if (candidate.projectId) return err({ kind: "already_linked" });
      const client = await usableClient(clientId);
      if (!client.ok) return client;
      const id = newId<"Project">();
      const inserted = await repository.insertProject({
        id,
        clientId,
        name: candidate.name,
        externalId,
        archivedAt: null,
      });
      if (!inserted) return err({ kind: "already_linked" });
      await audit.record({
        actorPersonId: actor,
        action: "catalog.create_project",
        entityType: ENTITY,
        entityId: id,
        payload: { externalId, clientId },
      });
      return summary(id);
    },
    async update(id, change, actor) {
      const project = await repository.getProject(id);
      if (!project) return err({ kind: "not_found" });
      const clientId =
        change.clientId !== undefined && change.clientId !== project.clientId
          ? change.clientId
          : undefined;
      if (clientId) {
        const client = await usableClient(clientId);
        if (!client.ok) return client;
      }
      const archiving =
        change.archived !== undefined && change.archived !== (project.archivedAt !== null);
      if (clientId || archiving) {
        await repository.updateProject(id, {
          ...(clientId ? { clientId } : {}),
          ...(archiving ? { archivedAt: change.archived ? clock.now() : null } : {}),
        });
        await audit.record({
          actorPersonId: actor,
          action: "catalog.update_project",
          entityType: ENTITY,
          entityId: id,
          payload: {
            ...(clientId ? { clientFrom: project.clientId, clientTo: clientId } : {}),
            ...(archiving ? { archived: change.archived } : {}),
          },
        });
      }
      if (archiving) {
        const codes = await repository.liveChargeCodesOf(id);
        if (codes.length > 0) await chargeCodesChanged(codes.map((c) => c.id));
      }
      return summary(id);
    },
    // Sin los que agrupan subproyectos ni los cerrados (D149).
    candidates: async () => (await repository.listExternalProjects()).filter(isOffered),
    async dismissCandidate(externalId, dismissed, actor) {
      const candidate = await repository.getExternalProject(externalId);
      if (!candidate) return err({ kind: "candidate_not_found" });
      if (candidate.projectId) return err({ kind: "already_linked" });
      if (dismissed !== (candidate.dismissedAt !== null)) {
        await repository.setExternalProjectDismissed(externalId, dismissed ? clock.now() : null);
        await audit.record({
          actorPersonId: actor,
          action: dismissed ? "catalog.dismiss_candidate" : "catalog.restore_candidate",
          entityType: "external_project",
          entityId: externalId,
        });
      }
      const after = await repository.getExternalProject(externalId);
      return after ? ok(after) : err({ kind: "candidate_not_found" });
    },
  };
};
