import type { Id } from "../../../shared/kernel/index.ts";

/** Unidad de trabajo (issue de GitHub, D88). */
export type WorkItemId = Id<"WorkItem">;

/** Repositorio canónico (`github.com/org/repo`, D118). */
export type RepositoryId = Id<"Repository">;
