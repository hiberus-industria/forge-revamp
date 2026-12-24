import type { AuditRecorder } from "../../../shared/audit/index.ts";
import { type AsyncResult, err, type Id, newId, ok } from "../../../shared/kernel/index.ts";
import {
  type AliasDecision,
  type AliasStatus,
  aliasFromMatch,
  decideAlias,
  type ModelAlias,
  type ModelAliasId,
  type ModelId,
  type ModelMatch,
  matchModel,
  modelFromCatalog,
  normalizeModelKey,
  reevaluate,
} from "../domain/model.ts";
import type { SubscriptionId } from "../domain/subscription.ts";
import type { AliasUses, PricingRepository, UnvaluedUses } from "./ports.ts";

interface Deps {
  readonly repository: PricingRepository;
  readonly audit: AuditRecorder;
  readonly unvalued: UnvaluedUses;
  readonly aliasUses: AliasUses;
}

const matchFor = async (repository: PricingRepository, raw: string): Promise<ModelMatch> =>
  matchModel(raw, await repository.catalogByMatchKey(normalizeModelKey(raw)));

/** Proveedor de respaldo de una suscripción: decide la tarifa API de un modelo nuevo (D139). */
const fallbackOf = async (
  repository: PricingRepository,
  id: SubscriptionId | null,
): Promise<string | null> =>
  id ? ((await repository.getSubscription(id))?.fallbackPriceProvider ?? null) : null;

/** Crea el modelo si aún no existe, con los datos de la fuente. `false` si la fuente no lo conoce. */
const ensureModel = async (
  repository: PricingRepository,
  id: ModelId,
  fallbackProvider: string | null,
): Promise<boolean> => {
  if (await repository.getModel(id)) return true;
  const entries = await repository.catalogByModel(id);
  if (entries.length === 0) return false;
  await repository.insertModel(modelFromCatalog(id, entries, fallbackProvider));
  return true;
};

export interface ResolveModelInput {
  readonly raw: string;
  readonly toolKind: string;
  /** Suscripción del canal: su proveedor de respaldo decide la tarifa API de un modelo nuevo (D139). */
  readonly subscriptionId: SubscriptionId | null;
}

export type ResolveModel = (input: ResolveModelInput) => Promise<ModelAlias>;

/**
 * `pricing.resolveModel` (D117, D139): el alias de una cadena de modelo, creándolo si no existe
 * (`auto` si la coincidencia es única, `pending` si no). Un `pending` se vuelve a evaluar cada vez
 * (D140). Lo llama el barrido de valoración (P2.2); idempotente.
 */
export const resolveModel =
  ({ repository }: Pick<Deps, "repository">): ResolveModel =>
  async ({ raw, toolKind, subscriptionId }) => {
    const existing = await repository.findAlias(raw, toolKind);
    if (existing && existing.status !== "pending") return existing;
    const fallback = await fallbackOf(repository, subscriptionId);
    const match = await matchFor(repository, raw);
    if (existing) {
      const next = reevaluate(existing, match);
      if (!next?.modelId || !(await ensureModel(repository, next.modelId, fallback))) {
        return existing;
      }
      await repository.updateAlias(next);
      return next;
    }
    const fields = aliasFromMatch(match);
    const resolved =
      fields.modelId && !(await ensureModel(repository, fields.modelId, fallback))
        ? { modelId: null, status: "pending" as const }
        : fields;
    return repository.insertAlias({
      id: newId<"ModelAlias">() as ModelAliasId,
      raw,
      toolKind: null,
      ...resolved,
    });
  };

export interface ModelRef {
  readonly id: ModelId;
  readonly displayName: string;
}

/** Un alias tal y como lo ve Catálogo: su modelo, la sugerencia si está por decidir y su efecto. */
export interface AliasView {
  readonly alias: ModelAlias;
  readonly model: ModelRef | null;
  readonly suggestion: ModelRef | null;
  /** Usos que esperan a este alias para valorarse (la última pasada de la valoración). */
  readonly unvaluedUses: number;
}

const refOf = async (repository: PricingRepository, id: ModelId): Promise<ModelRef> => {
  const model = await repository.getModel(id);
  if (model) return { id, displayName: model.displayName };
  const entries = await repository.catalogByModel(id);
  const vendor = id.slice(0, id.indexOf("/"));
  const own = entries.find((e) => e.provider === vendor) ?? entries[0];
  return { id, displayName: own?.name ?? id };
};

const viewOf = async (
  repository: PricingRepository,
  alias: ModelAlias,
  unvalued: ReadonlyMap<string, number>,
): Promise<AliasView> => {
  const model = alias.modelId ? await refOf(repository, alias.modelId) : null;
  const unvaluedUses = unvalued.get(alias.id) ?? 0;
  if (alias.status !== "pending") return { alias, model, suggestion: null, unvaluedUses };
  const match = await matchFor(repository, alias.raw);
  const suggested = match.kind === "ambiguous" ? match.candidates[0] : undefined;
  return {
    alias,
    model,
    suggestion: suggested ? await refOf(repository, suggested) : null,
    unvaluedUses,
  };
};

export type ListAliases = (status: AliasStatus | null) => Promise<AliasView[]>;

export const listAliases =
  ({ repository, unvalued }: Pick<Deps, "repository" | "unvalued">): ListAliases =>
  async (status) => {
    const counts = await unvalued.countByAlias();
    return Promise.all(
      (await repository.listAliases(status)).map((a) => viewOf(repository, a, counts)),
    );
  };

export type DecideAliasError = { readonly kind: "not_found" } | { readonly kind: "unknown_model" };

export type DecideAlias = (
  id: ModelAliasId,
  decision: AliasDecision,
  actor: Id<"Person">,
) => AsyncResult<AliasView, DecideAliasError>;

/**
 * Lo que decide un manager en Catálogo (09 § Modelos, D140): asignar un modelo conocido por la
 * fuente, o marcarlo «sin precio» (D103). Un modelo nuevo toma su tarifa API como si se hubiera
 * reconocido solo, por la suscripción que más usa el alias (D139). Se audita. La revaloración de los meses abiertos la
 * hace la valoración al ver cambiada la huella de pricing (D117, D143); hasta su siguiente pasada,
 * `unvaluedUses` sigue contando los usos que esperaban al alias.
 */
export const decide =
  ({ repository, audit, unvalued, aliasUses }: Deps): DecideAlias =>
  async (id, decision, actor) => {
    const alias = await repository.getAlias(id);
    if (!alias) return err({ kind: "not_found" });
    if (decision.status === "confirmed") {
      const fallback = await fallbackOf(repository, await aliasUses.mainSubscription(alias));
      if (!(await ensureModel(repository, decision.modelId, fallback))) {
        return err({ kind: "unknown_model" });
      }
    }
    const next = decideAlias(alias, decision);
    await repository.updateAlias(next);
    await audit.record({
      actorPersonId: actor,
      action: "pricing.decideAlias",
      entityType: "model_alias",
      entityId: alias.id,
      payload: {
        raw: alias.raw,
        from: { status: alias.status, modelId: alias.modelId },
        to: { status: next.status, modelId: next.modelId },
      },
    });
    return ok(await viewOf(repository, next, await unvalued.countByAlias()));
  };

export type SearchModels = (query: string) => Promise<{ id: ModelId; name: string }[]>;

/** Modelos de la fuente para elegir uno en Catálogo; sin texto, ninguno. */
export const searchModels =
  ({ repository }: Pick<Deps, "repository">): SearchModels =>
  async (query) => {
    const q = query.trim();
    return q.length < 2 ? [] : repository.searchCatalog(q, 20);
  };
