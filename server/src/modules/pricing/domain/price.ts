import type { Day, Id } from "../../../shared/kernel/index.ts";
import { versionAt } from "./dated.ts";

/**
 * Precio de un modelo en un proveedor, en USD por millón de tokens (06 § Valoración). Los importes
 * son decimales con punto, sin redondear (como `numeric` en Postgres). `over200k` y `tiers` se
 * guardan con la forma de models.dev, que es la que lee la valoración.
 */
export interface PriceComponents {
  readonly input: string;
  readonly output: string;
  readonly cacheRead: string | null;
  readonly cacheWrite: string | null;
  readonly cacheWrite1h: string | null;
  readonly reasoning: string | null;
  readonly over200k: unknown;
  readonly tiers: unknown;
}

/** Precio que publica la fuente hoy para `(proveedor, clave del modelo en ese proveedor)`. */
export interface CatalogPrice {
  readonly provider: string;
  readonly modelKey: string;
  readonly components: PriceComponents;
}

export type PriceVersionId = Id<"PriceVersion">;

export interface PriceVersion extends CatalogPrice {
  readonly id: PriceVersionId;
  readonly validFrom: Day;
}

/** JSON con las claves ordenadas: dos objetos iguales dan el mismo texto. */
const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
};

/** Huella de un precio: cambia si y solo si cambia algún componente (04 § models.dev). */
export const priceFingerprint = (components: PriceComponents): string => canonicalJson(components);

export const priceKey = (provider: string, modelKey: string): string =>
  JSON.stringify([provider, modelKey]);

/**
 * Versiones nuevas de un snapshot (D137): solo las de un precio que no existía o que cambió frente a
 * la última versión guardada. `latest` es la huella de la última versión de cada `priceKey`.
 */
export const newPriceVersions = (
  latest: ReadonlyMap<string, string>,
  snapshot: readonly CatalogPrice[],
): CatalogPrice[] =>
  snapshot.filter(
    (p) => latest.get(priceKey(p.provider, p.modelKey)) !== priceFingerprint(p.components),
  );

/**
 * Precio vigente un día (D137). Antes de la primera versión vale la primera: un modelo entra en el
 * catálogo el día que la sincronización lo ve, aunque haya usos anteriores (p. ej. de una relectura).
 */
export const priceAt = (versions: readonly PriceVersion[], day: Day): PriceVersion | null => {
  const current = versionAt(versions, day);
  if (current) return current;
  let first: PriceVersion | null = null;
  for (const v of versions) if (first === null || v.validFrom < first.validFrom) first = v;
  return first;
};
