import type { Id } from "../../../shared/kernel/index.ts";
import type { UpstreamRepository } from "./work-item.ts";

/** Propuesta de cambio de código (PR, D90). */
export type ChangeRequestId = Id<"ChangeRequest">;

/** D175: `closed` = cerrada sin merge. Una PR reabierta vuelve a `open` o `draft`. */
export type ChangeRequestState = "open" | "draft" | "merged" | "closed";

export type ReviewState = "approved" | "changes_requested" | "commented" | "dismissed";

/** Revisión de una PR: solo metadatos, nunca el cuerpo (D4). */
export interface UpstreamReview {
  readonly externalId: string;
  readonly state: ReviewState;
  /** Revisión de una app o bot (también la revisión de Copilot): no cuenta como ronda (D90). */
  readonly byBot: boolean;
  /** Commit revisado; nulo si ya no existe. */
  readonly commitSha: string | null;
  readonly submittedAt: Date;
}

/** Una PR tal como la publica el alojamiento de código (ya traducida por la ACL). */
export interface UpstreamChangeRequest {
  readonly repository: UpstreamRepository;
  readonly number: number;
  readonly title: string;
  readonly state: ChangeRequestState;
  readonly createdAt: Date;
  /** Sale de borrador; = `createdAt` si nunca lo fue; nulo si aún es borrador. */
  readonly readyAt: Date | null;
  readonly mergedAt: Date | null;
  readonly closedAt: Date | null;
  readonly updatedAt: Date;
  readonly headBranch: string;
  readonly baseBranch: string;
  readonly headSha: string;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
  readonly commits: number;
  /** Issues que cierra (`Closes #56`), en este repo u otro de la organización. */
  readonly closingIssues: readonly {
    readonly repository: UpstreamRepository;
    readonly number: number;
  }[];
  readonly reviews: readonly UpstreamReview[];
}

export type CheckKind = "check_suite" | "workflow_run";

/**
 * Resultado de CI de un SHA (D90): una check suite de una app que no es Actions o un intento de un
 * workflow run. La ACL ya quita lo de Copilot y lo que no ha terminado.
 */
export interface UpstreamCheck {
  readonly headSha: string;
  readonly kind: CheckKind;
  readonly externalId: string;
  readonly name: string;
  /** `success`, `failure`, `timed_out`, `cancelled`, `action_required`, `skipped`, `neutral`… */
  readonly conclusion: string;
  readonly attempt: number;
  readonly completedAt: Date;
}

/** Ramas que reciben trabajo de todo el equipo por nombre (red para repos con push directo, D75). */
const INTEGRATION_NAMES = new Set(["main", "master", "develop"]);

export interface BranchFacts {
  /** Rama por defecto del repo; nula si no se conoce. */
  readonly defaultBranch: string | null;
  /** Es destino (`base`) de alguna PR conocida. */
  readonly isBase: boolean;
  /** Pertenece a una issue: rama vinculada o número inicial que resuelve a una issue del repo. */
  readonly belongsToIssue: boolean;
}

/**
 * Rama de integración (05 § Ramas de integración, D75): la rama por defecto, `main`, `master`,
 * `develop`, `release/*` o el destino de alguna PR que no pertenece a ninguna issue. Una PR cuya
 * head lo es solo suma lo de sus issues.
 */
export const isIntegrationBranch = (branch: string, facts: BranchFacts): boolean =>
  branch === facts.defaultBranch ||
  INTEGRATION_NAMES.has(branch) ||
  branch.startsWith("release/") ||
  (facts.isBase && !facts.belongsToIssue);

/** Rondas de revisión (D90): commits distintos con alguna revisión humana. */
export const reviewRounds = (
  reviews: readonly Pick<UpstreamReview, "byBot" | "commitSha" | "externalId">[],
): number =>
  new Set(reviews.filter((r) => !r.byBot).map((r) => r.commitSha ?? `review:${r.externalId}`)).size;

/** Conclusiones que cuentan como CI en rojo; `action_required`, `skipped` o `neutral` no (04). */
const RED = new Set(["failure", "timed_out"]);

export interface CiSignals {
  /** Algún check en rojo en cualquier head de la PR antes del merge (o hasta ahora, si no hay). */
  readonly redBeforeMerge: boolean;
  /** Algún workflow relanzado (`run_attempt > 1`). */
  readonly reruns: boolean;
}

export const ciSignals = (
  checks: readonly Pick<UpstreamCheck, "conclusion" | "attempt" | "completedAt">[],
  mergedAt: Date | null,
): CiSignals => ({
  redBeforeMerge: checks.some(
    (c) => RED.has(c.conclusion) && (mergedAt === null || c.completedAt <= mergedAt),
  ),
  reruns: checks.some((c) => c.attempt > 1),
});
