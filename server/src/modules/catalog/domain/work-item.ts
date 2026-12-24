import type { Id } from "../../../shared/kernel/index.ts";
import type { ChargeCodeError, ChargeCodeId } from "./charge-code.ts";

/** Unidad de trabajo (issue de GitHub, D88). */
export type WorkItemId = Id<"WorkItem">;

/** Repositorio canónico (`github.com/org/repo`, D118). */
export type RepositoryId = Id<"Repository">;

/** Un repositorio tal como lo publica el alojamiento de código (ya traducido por la ACL). */
export interface UpstreamRepository {
  /** Id estable del alojamiento: no cambia al renombrar ni al transferir (D118). */
  readonly externalId: number;
  /** `github.com/org/repo`, como lo escribe `gitctx` en los usos. */
  readonly canonical: string;
  /** Rama por defecto (rama de integración, D75); nula si no viene: se conserva la guardada. */
  readonly defaultBranch: string | null;
  /** Visibilidad (D177); sin ella (avisos que no la traen) se conserva la guardada. */
  readonly visibility?: RepositoryVisibility | null;
}

export type RepositoryVisibility = "public" | "private" | "internal";

export type WorkItemState = "open" | "closed";
export type StateReason = "completed" | "not_planned" | "duplicate";

/** Una issue tal como la publica el alojamiento de código (ya traducida por la ACL). */
export interface UpstreamIssue {
  /** Repositorio donde está ahora (si se transfirió, el nuevo). */
  readonly repository: UpstreamRepository;
  readonly number: number;
  readonly title: string;
  readonly state: WorkItemState;
  readonly stateReason: StateReason | null;
  readonly closedAt: Date | null;
  readonly updatedAt: Date;
  /** Tipo de issue de la organización; nulo = «Sin tipo» (D93). */
  readonly type: string | null;
  readonly labels: readonly string[];
  /** Ramas vinculadas oficialmente (D47). */
  readonly linkedBranches: readonly string[];
  /** Valor del campo «Redmine» en cada Project donde está la issue y lo tiene relleno (D67). */
  readonly chargeCodeRefs: readonly string[];
  /** Reaperturas de la *timeline* (D121). */
  readonly reopened: readonly { readonly externalId: string; readonly at: Date }[];
}

/**
 * Una issue pedida por su número: leída (quizá ya en otro repo, si se transfirió), inexistente en un
 * repo que sí se ve, o de un repo que no se ve, y entonces no se sabe nada de ella.
 */
export type IssueLookup =
  | { readonly kind: "found"; readonly issue: UpstreamIssue }
  | { readonly kind: "gone" }
  | { readonly kind: "hidden" };

/**
 * Qué dice el campo «Redmine» de una issue (D67): vacío, un id, o valores distintos en varios
 * Projects (conflicto: no se enlaza y se avisa, resultado determinista).
 */
export type ChargeCodeField =
  | { readonly kind: "empty" }
  | { readonly kind: "ref"; readonly ref: string }
  | { readonly kind: "conflict" };

export const chargeCodeFieldOf = (refs: readonly string[]): ChargeCodeField => {
  const distinct = [...new Set(refs)];
  if (distinct.length === 0) return { kind: "empty" };
  if (distinct.length > 1) return { kind: "conflict" };
  return { kind: "ref", ref: distinct[0] as string };
};

/** La partida de un id, según el catálogo y, si no está, el gestor de tareas. */
export type ChargeCodeResolution =
  | {
      readonly kind: "known";
      readonly id: ChargeCodeId;
      readonly status: "open" | "closed";
      readonly deleted: boolean;
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "unknown_project" };

/** Enlace de una issue con su partida: lo que se guarda en el work item. */
export interface ChargeCodeLink {
  readonly chargeCodeId: ChargeCodeId | null;
  readonly error: ChargeCodeError | null;
  readonly ref: string | null;
}

/**
 * Enlace que sale del campo «Redmine» (D67, D119): vacío → sin tarea ni error; conflicto → sin
 * tarea y `conflict`; id de una partida conocida → esa partida, con `closed` o `not_found` si no
 * admite imputación (la imputación ya la salta, D150); id desconocido → sin tarea y su motivo.
 */
export const linkOf = (
  field: ChargeCodeField,
  resolution: ChargeCodeResolution | null,
): ChargeCodeLink => {
  if (field.kind === "empty") return { chargeCodeId: null, error: null, ref: null };
  if (field.kind === "conflict") return { chargeCodeId: null, error: "conflict", ref: null };
  if (resolution === null || resolution.kind !== "known") {
    return { chargeCodeId: null, error: resolution?.kind ?? "not_found", ref: field.ref };
  }
  const error = resolution.deleted ? "not_found" : resolution.status === "closed" ? "closed" : null;
  return { chargeCodeId: resolution.id, error, ref: field.ref };
};

/** Lo que una issue ya guarda del enlace (para saber si cambia). */
export type StoredLink = ChargeCodeLink;

/** Si el campo «Redmine» cambió desde la última lectura (y hay que volver a resolverlo). */
export const fieldChanged = (stored: StoredLink | null, field: ChargeCodeField): boolean => {
  if (stored === null) return true;
  if (field.kind === "empty") return stored.ref !== null || stored.error !== null;
  if (field.kind === "conflict") return stored.error !== "conflict";
  return stored.ref !== field.ref;
};

/** Si el cambio de enlace afecta a la imputación: cambia la partida (05 § Recálculo). */
export const linkAffectsAttribution = (before: StoredLink | null, after: ChargeCodeLink): boolean =>
  (before?.chargeCodeId ?? null) !== after.chargeCodeId;

/** Un id de tarea con forma válida (entero positivo): otro valor ni se busca (`not_found`). */
export const isTaskRef = (ref: string): boolean => /^[1-9]\d{0,17}$/.test(ref);
