import type { AuditRecorder } from "../../../shared/audit/index.ts";
import {
  type AsyncResult,
  type Clock,
  err,
  type Id,
  newId,
  ok,
} from "../../../shared/kernel/index.ts";
import {
  type ArchiveClientError,
  type Client,
  type ClientId,
  type ClientNameError,
  canArchive,
  clientName,
} from "../domain/client.ts";
import type { CatalogRepository, ClientSummary } from "./ports.ts";

interface Deps {
  readonly repository: CatalogRepository;
  readonly audit: AuditRecorder;
  readonly clock: Clock;
}

type Actor = Id<"Person">;

export type ClientError =
  | ClientNameError
  | ArchiveClientError
  | { readonly kind: "not_found" }
  | { readonly kind: "duplicate_name" };

export interface Clients {
  list(): Promise<ClientSummary[]>;
  create(name: string, actor: Actor): AsyncResult<ClientSummary, ClientError>;
  /** Renombrar y archivar/recuperar (D86). */
  update(
    id: ClientId,
    change: { name?: string; archived?: boolean },
    actor: Actor,
  ): AsyncResult<ClientSummary, ClientError>;
}

const ENTITY = "client";

export const clients = ({ repository, audit, clock }: Deps): Clients => {
  const summary = async (id: ClientId): AsyncResult<ClientSummary, ClientError> => {
    const client = await repository.getClient(id);
    if (!client) return err({ kind: "not_found" });
    return ok({ client, activeProjects: await repository.activeProjectsOf(id) });
  };
  return {
    list: () => repository.listClients(),
    async create(raw, actor) {
      const name = clientName(raw);
      if (!name.ok) return name;
      const client: Client = { id: newId(), name: name.value, internal: false, archivedAt: null };
      if (!(await repository.insertClient(client))) return err({ kind: "duplicate_name" });
      await audit.record({
        actorPersonId: actor,
        action: "catalog.create_client",
        entityType: ENTITY,
        entityId: client.id,
        payload: { name: client.name },
      });
      return ok({ client, activeProjects: 0 });
    },
    async update(id, change, actor) {
      const current = await summary(id);
      if (!current.ok) return current;
      const { client, activeProjects } = current.value;
      const archiving =
        change.archived !== undefined && change.archived !== (client.archivedAt !== null);
      // Las reglas, antes de cambiar nada: un archivo rechazado no deja el nombre a medias.
      if (archiving && change.archived) {
        const allowed = canArchive(client, activeProjects);
        if (!allowed.ok) return allowed;
      }
      if (change.name !== undefined) {
        const name = clientName(change.name);
        if (!name.ok) return name;
        if (name.value !== client.name) {
          if (!(await repository.renameClient(id, name.value))) {
            return err({ kind: "duplicate_name" });
          }
          await audit.record({
            actorPersonId: actor,
            action: "catalog.rename_client",
            entityType: ENTITY,
            entityId: id,
            payload: { from: client.name, to: name.value },
          });
        }
      }
      if (archiving) {
        await repository.setClientArchived(id, change.archived ? clock.now() : null);
        await audit.record({
          actorPersonId: actor,
          action: change.archived ? "catalog.archive_client" : "catalog.restore_client",
          entityType: ENTITY,
          entityId: id,
        });
      }
      return summary(id);
    },
  };
};
