import type { ChargeCodeId } from "../domain/charge-code.ts";
import type { RepositoryId, WorkItemId } from "../domain/work-item.ts";

/** Clave `(repositorio, rama)` de un vínculo de rama. */
export interface BranchKey {
  readonly repositoryId: RepositoryId;
  readonly branch: string;
}

/** Clave `(repositorio, número)` de una issue. */
export interface IssueKey {
  readonly repositoryId: RepositoryId;
  readonly number: number;
}

/** `repositorio|rama` o `repositorio|número`: la clave de los mapas de las búsquedas. */
export const keyOf = (k: BranchKey | IssueKey): string =>
  `${k.repositoryId}|${"branch" in k ? k.branch : k.number}`;

/**
 * Lo que la imputación lee del catálogo (03: `findWorkItemByBranch` y compañía). Solo lecturas,
 * por lotes: el barrido resuelve cientos de usos a la vez.
 */
export interface CatalogLookups {
  /** Repositorio de cada nombre (canónico o alias, sin distinguir mayúsculas, D118). */
  repositoriesByName(names: readonly string[]): Promise<ReadonlyMap<string, RepositoryId>>;
  /** Nombres de un repositorio: canónico y alias (los usos guardan el que tenía el clon). */
  repositoryNames(id: RepositoryId): Promise<string[]>;
  /** Issue con esa rama vinculada; si hay varias, la de número más bajo (determinista). */
  workItemsByLinkedBranch(keys: readonly BranchKey[]): Promise<ReadonlyMap<string, WorkItemId>>;
  /** Issue `repo#número`, si existe (también borradas: sus usos siguen imputados, D118). */
  workItemsByNumber(keys: readonly IssueKey[]): Promise<ReadonlyMap<string, WorkItemId>>;
  /** Partida de cada issue que existe (`null` si no tiene campo «Redmine»). */
  workItemChargeCodes(
    ids: readonly WorkItemId[],
  ): Promise<ReadonlyMap<WorkItemId, ChargeCodeId | null>>;
  /** De estas partidas, las que admiten imputación: abiertas, no borradas y con el proyecto sin archivar (D119, D147). */
  usableChargeCodes(ids: readonly ChargeCodeId[]): Promise<ReadonlySet<ChargeCodeId>>;
  /** Issues que apuntan a alguna de estas partidas. */
  workItemsWithChargeCodes(ids: readonly ChargeCodeId[]): Promise<WorkItemId[]>;
}
