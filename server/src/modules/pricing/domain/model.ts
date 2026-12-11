import type { Id } from "../../../shared/kernel/index.ts";

/**
 * Modelo canónico (`anthropic/claude-sonnet-5.5`): `fabricante/clave normalizada` (D139). Lo usan
 * la valoración, el contexto (D107) y los informes; las cadenas que ve cada herramienta son alias.
 */
export type ModelId = string & { readonly __brand: "ModelId" };

export interface Model {
  readonly id: ModelId;
  readonly vendor: string;
  readonly displayName: string;
  /** Proveedor de la tarifa API (06 § Datos de referencia, D139). */
  readonly apiPriceProvider: string;
  /** Multiplicador del *fast mode* (D57); la fuente no lo publica. */
  readonly fastModeMultiplier: string;
  /** Ventana de contexto que publica la fuente (D91, D107). */
  readonly contextWindow: number | null;
}

/** Un modelo tal y como lo publica un proveedor en la fuente de precios. */
export interface CatalogModel {
  readonly provider: string;
  /** Clave del modelo en ese proveedor (`claude-sonnet-5-5`, `z-ai/glm-5.3`). */
  readonly modelKey: string;
  /** Lo que dice la fuente que es (`anthropic/claude-sonnet-5-5`), o `proveedor/clave` si no lo dice. */
  readonly canonicalRaw: string;
  /** La fuente declara el canónico (si no, `canonicalRaw` es `proveedor/clave`). */
  readonly canonicalDeclared: boolean;
  readonly name: string;
  readonly openWeights: boolean;
  readonly contextWindow: number | null;
  /** Tiene un precio de entrada o de salida mayor que 0. */
  readonly priced: boolean;
}

const DATE_SUFFIX = /(?:[-@](?:\d{8}|\d{4}-\d{2}-\d{2}))$/;
/** `5-5` → `5.5`: dos números cortos separados por un guion son una versión, no dos partes. */
const VERSION = /(^|\D)(\d{1,2})-(\d{1,2})(?=\D|$)/g;

/**
 * Clave con la que se comparan las cadenas de modelo (D139): minúsculas, sin prefijo de proveedor
 * (`z-ai/glm-5.3` → `glm-5.3`), sin sufijo de fecha (`-20261015`) y con las versiones con punto
 * (`claude-sonnet-5-5` y `claude-sonnet-5.5` → `claude-sonnet-5.5`).
 */
export const normalizeModelKey = (raw: string): string => {
  const last = raw.trim().toLowerCase().split("/").pop() ?? "";
  const undated = last.replace(DATE_SUFFIX, "");
  // Dos pasadas: `1-2-3` solapa y la primera solo cambia `1-2`.
  return undated.replace(VERSION, "$1$2.$3").replace(VERSION, "$1$2.$3");
};

/** Modelo canónico de una entrada de la fuente: `fabricante/clave normalizada`. */
export const canonicalModelId = (canonicalRaw: string): ModelId => {
  const slash = canonicalRaw.indexOf("/");
  const vendor = slash > 0 ? canonicalRaw.slice(0, slash).toLowerCase() : "";
  return `${vendor}/${normalizeModelKey(canonicalRaw)}` as ModelId;
};

export const vendorOf = (id: ModelId): string => id.slice(0, id.indexOf("/"));

export type ModelMatch =
  | { readonly kind: "unique"; readonly modelId: ModelId }
  /** Candidatos de más a menos proveedores que lo publican: el primero es la sugerencia. */
  | { readonly kind: "ambiguous"; readonly candidates: readonly ModelId[] }
  | { readonly kind: "none" };

/**
 * Coincidencia automática de una cadena de modelo (D139). `sameKey` son las entradas de la fuente
 * cuya clave normalizada es la de `raw` (la busca el repositorio por índice). Se agrupan por modelo
 * canónico: uno solo es una coincidencia; varios, una duda que decide un manager. Si alguna entrada
 * declara su canónico, solo cuentan esas: un revendedor que no lo declara (`azure/gpt-5.3-codex`)
 * no convierte en duda lo que el resto dice con claridad.
 */
export const matchModel = (raw: string, sameKey: readonly CatalogModel[]): ModelMatch => {
  const key = normalizeModelKey(raw);
  const entries = sameKey.filter((e) => normalizeModelKey(e.modelKey) === key);
  const declared = entries.filter((e) => e.canonicalDeclared);
  const counts = new Map<ModelId, number>();
  for (const entry of declared.length > 0 ? declared : entries) {
    const id = canonicalModelId(entry.canonicalRaw);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const candidates = [...counts.entries()]
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
    .map(([id]) => id);
  const [first] = candidates;
  if (first === undefined) return { kind: "none" };
  return candidates.length === 1
    ? { kind: "unique", modelId: first }
    : { kind: "ambiguous", candidates };
};

/**
 * Proveedor de la tarifa API (06 § Datos de referencia, D139): un modelo de pesos abiertos visto por
 * un canal con proveedor de respaldo se valora con ese proveedor (LiteLLM → TensorX, D29); el resto,
 * con su fabricante si este le da precio. Si no, el de respaldo y, en último caso, el primero con precio.
 */
export const apiPriceProviderFor = (
  id: ModelId,
  entries: readonly CatalogModel[],
  fallbackProvider: string | null,
): string => {
  const vendor = vendorOf(id);
  const priced = entries.filter((e) => e.priced);
  const has = (provider: string | null): provider is string =>
    provider !== null && priced.some((e) => e.provider === provider);
  if (entries.some((e) => e.openWeights) && has(fallbackProvider)) return fallbackProvider;
  if (has(vendor)) return vendor;
  if (has(fallbackProvider)) return fallbackProvider;
  return [...priced].sort((a, b) => (a.provider < b.provider ? -1 : 1))[0]?.provider ?? vendor;
};

/** Modelo nuevo a partir de las entradas de la fuente con ese canónico (D139). */
export const modelFromCatalog = (
  id: ModelId,
  entries: readonly CatalogModel[],
  fallbackProvider: string | null,
): Model => {
  const vendor = vendorOf(id);
  const own = entries.find((e) => e.provider === vendor) ?? entries[0];
  return {
    id,
    vendor,
    displayName: own?.name ?? id,
    apiPriceProvider: apiPriceProviderFor(id, entries, fallbackProvider),
    fastModeMultiplier: "2",
    contextWindow:
      own?.contextWindow ?? entries.find((e) => e.contextWindow)?.contextWindow ?? null,
  };
};

export type ModelAliasId = Id<"ModelAlias">;
export type AliasStatus = "auto" | "confirmed" | "pending" | "unpriced";

/**
 * Cadena de modelo de una herramienta y el modelo canónico que es (D58, D103). `toolKind` nulo: vale
 * para cualquier herramienta (los alias automáticos); con valor, solo para esa y gana al general.
 */
export interface ModelAlias {
  readonly id: ModelAliasId;
  readonly raw: string;
  readonly toolKind: string | null;
  readonly modelId: ModelId | null;
  readonly status: AliasStatus;
}

/** Estado de un alias nuevo según la coincidencia (D139): `auto` si es única, `pending` si no. */
export const aliasFromMatch = (match: ModelMatch): Pick<ModelAlias, "modelId" | "status"> =>
  match.kind === "unique"
    ? { modelId: match.modelId, status: "auto" }
    : { modelId: null, status: "pending" };

/**
 * Un alias `pending` se vuelve a evaluar cada vez que se resuelve (D140): pasa a `auto` en cuanto la
 * fuente publica un único modelo con esa clave. Los decididos (`auto`, `confirmed`, `unpriced`) no
 * cambian solos. Devuelve `null` si no cambia.
 */
export const reevaluate = (alias: ModelAlias, match: ModelMatch): ModelAlias | null =>
  alias.status === "pending" && match.kind === "unique"
    ? { ...alias, modelId: match.modelId, status: "auto" }
    : null;

/** Lo que decide un manager en Catálogo (D140): cualquier alias pasa a un modelo o a «sin precio». */
export type AliasDecision =
  | { readonly status: "confirmed"; readonly modelId: ModelId }
  | { readonly status: "unpriced" };

export const decideAlias = (alias: ModelAlias, decision: AliasDecision): ModelAlias =>
  decision.status === "confirmed"
    ? { ...alias, modelId: decision.modelId, status: "confirmed" }
    : { ...alias, modelId: null, status: "unpriced" };
