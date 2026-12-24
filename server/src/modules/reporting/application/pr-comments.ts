// Job `reporting.prComment` (05 § Coste por PR): publica o edita el comentario de coste de cada PR
// con el marcador. Corre cada 15 min (el debounce: dos cambios en ese rato dan una sola edición) y
// al mergearse una PR (el comentario final, sin esperar). Solo edita si el cuerpo cambió.
import { createHash } from "node:crypto";
import { type AsyncResult, type Clock, type Id, ok } from "../../../shared/kernel/index.ts";
import type { SweepRecorder } from "../../../shared/sweeps/index.ts";
import {
  type ClosingIssue,
  PR_COST_MARKER,
  type PrCostRow,
  prReference,
  prTotal,
  renderPrComment,
} from "../domain/pr-comment.ts";

export const PR_COMMENT_JOB = "reporting.prComment";

type ChangeRequestId = Id<"ChangeRequest">;

/** Cuánto tiempo tras el merge o cierre se sigue actualizando (usos que llegan tarde). */
const AFTER_CLOSE_MS = 35 * 24 * 60 * 60 * 1000;

export interface PrTarget {
  readonly id: ChangeRequestId;
  /** `github.com/org/repo`. */
  readonly repository: string;
  readonly number: number;
  /** `public`, `private`, `internal`; nula si aún no se conoce. */
  readonly visibility: string | null;
}

export interface StoredComment {
  readonly externalId: string;
  readonly bodyHash: string;
}

export interface ChargeCodeRef {
  /** Id de la tarea en el gestor (`4821`). */
  readonly ref: string | null;
  readonly name: string;
}

/** Lecturas de catalog y de las vistas, y la tabla `reporting.pr_comments`. */
export interface PrCommentRepository {
  /**
   * Esas PRs, o las abiertas y las cerradas o mergeadas desde `closedSince`; en los dos casos, sin las
   * creadas antes de `createdSince`.
   */
  targets(
    filter: { readonly ids: readonly ChangeRequestId[] } | { readonly closedSince: Date },
    createdSince: Date | null,
  ): Promise<PrTarget[]>;
  costs(ids: readonly ChangeRequestId[]): Promise<ReadonlyMap<ChangeRequestId, PrCostRow[]>>;
  chargeCodes(ids: readonly string[]): Promise<ReadonlyMap<string, ChargeCodeRef>>;
  /** Issues de cierre de cada PR, con su tipo. */
  closingIssues(
    ids: readonly ChangeRequestId[],
  ): Promise<ReadonlyMap<ChangeRequestId, ClosingIssue[]>>;
  stored(ids: readonly ChangeRequestId[]): Promise<ReadonlyMap<ChangeRequestId, StoredComment>>;
  save(id: ChangeRequestId, comment: StoredComment, at: Date): Promise<void>;
}

export type PullRequestCommentError = { readonly kind: "unavailable"; readonly reason: string };

/** Comentarios de una PR en el alojamiento de código (ACL `integrations/github`). */
export interface PullRequestComments {
  /** Comentario de la App con el marcador; `null` si no hay. */
  find(
    repository: string,
    number: number,
    marker: string,
  ): AsyncResult<string | null, PullRequestCommentError>;
  create(
    repository: string,
    number: number,
    body: string,
  ): AsyncResult<string, PullRequestCommentError>;
  /** `false` si el comentario ya no existe. */
  update(
    repository: string,
    commentId: string,
    body: string,
  ): AsyncResult<boolean, PullRequestCommentError>;
}

export interface PrCommentLabelsConfig {
  readonly tool: (toolKind: string) => string;
  readonly chargeCode: (c: ChargeCodeRef) => string;
}

export interface PrCommentResult {
  readonly created: number;
  readonly updated: number;
  readonly unchanged: number;
  /** Repos públicos o de visibilidad desconocida (D177) y PRs sin coste. */
  readonly skipped: number;
  readonly failed: number;
  /** Motivo del primer fallo, para el log y Salud. */
  readonly firstError: string | null;
}

/** Lo que hace falta para la línea de referencia (D37, D91). */
export interface PrReferenceSource {
  /** Mediana del coste de cada tipo en este momento; nula sin muestra suficiente (invariante 11). */
  costMedians(): Promise<(type: string) => number | null>;
  /** URL de la ficha de una issue en la SPA; nula si no se conoce la URL pública de Forge. */
  fichaUrl(workItemId: string): string | null;
}

interface Deps {
  readonly repository: PrCommentRepository;
  /** Sin ella, el comentario no lleva la línea de referencia. */
  readonly reference?: PrReferenceSource;
  readonly comments: PullRequestComments;
  readonly labels: PrCommentLabelsConfig;
  readonly sweeps: SweepRecorder;
  readonly clock: Clock;
  /**
   * Fecha de lanzamiento: las PRs anteriores conservan su último comentario. Sus usos ya no están y lo
   * dejarían a 0 € (D214).
   */
  readonly launch: Date | null;
}

const hashOf = (body: string): string => createHash("sha256").update(body).digest("hex");

type Outcome = "created" | "updated" | "unchanged" | "skipped";

/** Publica o edita el comentario de una PR; el id se recupera por el marcador si se perdió. */
const upsert = async (
  deps: Deps,
  target: PrTarget,
  body: string,
  stored: StoredComment | undefined,
): AsyncResult<Outcome, PullRequestCommentError> => {
  const { comments } = deps;
  const hash = hashOf(body);
  if (stored?.bodyHash === hash) return ok("unchanged");
  let existing = stored?.externalId ?? null;
  if (existing !== null) {
    const updated = await comments.update(target.repository, existing, body);
    if (!updated.ok) return updated;
    if (updated.value) {
      await deps.repository.save(
        target.id,
        { externalId: existing, bodyHash: hash },
        deps.clock.now(),
      );
      return ok("updated");
    }
    existing = null;
  }
  // Sin id (o borrado): un `POST` anterior pudo publicar sin que llegara la respuesta.
  const found = await comments.find(target.repository, target.number, PR_COST_MARKER);
  if (!found.ok) return found;
  if (found.value !== null) {
    const updated = await comments.update(target.repository, found.value, body);
    if (!updated.ok) return updated;
    if (updated.value) {
      await deps.repository.save(
        target.id,
        { externalId: found.value, bodyHash: hash },
        deps.clock.now(),
      );
      return ok("updated");
    }
  }
  const created = await comments.create(target.repository, target.number, body);
  if (!created.ok) return created;
  await deps.repository.save(
    target.id,
    { externalId: created.value, bodyHash: hash },
    deps.clock.now(),
  );
  return ok("created");
};

const run = async (
  deps: Deps,
  ids: readonly ChangeRequestId[] | null,
): Promise<PrCommentResult> => {
  const now = deps.clock.now();
  const targets = await deps.repository.targets(
    ids === null ? { closedSince: new Date(now.getTime() - AFTER_CLOSE_MS) } : { ids },
    deps.launch,
  );
  // D177: en los repos públicos no se comenta; sin visibilidad conocida, tampoco.
  const visible = targets.filter((t) => t.visibility === "private" || t.visibility === "internal");
  const result = {
    created: 0,
    updated: 0,
    unchanged: 0,
    skipped: targets.length - visible.length,
    failed: 0,
    firstError: null as string | null,
  };
  if (visible.length === 0) return result;
  const prIds = visible.map((t) => t.id);
  const [costs, stored, closing] = await Promise.all([
    deps.repository.costs(prIds),
    deps.repository.stored(prIds),
    deps.reference ? deps.repository.closingIssues(prIds) : new Map<ChangeRequestId, never[]>(),
  ]);
  const medians = deps.reference ? await deps.reference.costMedians() : () => null;
  const fichaUrl = deps.reference ? deps.reference.fichaUrl : () => null;
  const chargeCodeIds = [
    ...new Set([...costs.values()].flatMap((rows) => rows.flatMap((r) => r.chargeCodeId ?? []))),
  ];
  const chargeCodes = await deps.repository.chargeCodes(chargeCodeIds);
  const labels = {
    tool: deps.labels.tool,
    chargeCode: (id: string) => {
      const c = chargeCodes.get(id);
      return c ? deps.labels.chargeCode(c) : null;
    },
  };
  for (const target of visible) {
    const previous = stored.get(target.id);
    const rows = costs.get(target.id) ?? [];
    const reference = prReference({
      total: prTotal(rows),
      issues: closing.get(target.id) ?? [],
      costMedian: medians,
      fichaUrl,
    });
    const body = renderPrComment(rows, labels, previous !== undefined, reference);
    if (body === null) {
      result.skipped += 1;
      continue;
    }
    const outcome = await upsert(deps, target, body, previous);
    if (outcome.ok) result[outcome.value] += 1;
    else {
      result.failed += 1;
      result.firstError ??= `${target.repository}#${target.number}: ${outcome.error.reason}`;
    }
  }
  return result;
};

/**
 * Pasada del job: con `ids`, solo esas PRs (merge); sin ellos, todas las vivas. Una PR que falla no
 * corta las demás; la pasada queda en `sweep_runs` como fallida y se reintenta en la siguiente.
 */
export const publishPrComments =
  (deps: Deps) =>
  async (ids: readonly ChangeRequestId[] | null): Promise<PrCommentResult> => {
    await deps.sweeps.started(PR_COMMENT_JOB);
    const result = await run(deps, ids);
    const processed = result.created + result.updated;
    if (result.failed > 0) await deps.sweeps.failed(PR_COMMENT_JOB, result.firstError ?? "error");
    else await deps.sweeps.succeeded(PR_COMMENT_JOB, { processed });
    return result;
  };
