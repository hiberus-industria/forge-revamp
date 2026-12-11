// ACL de models.dev (04 § ACL de precios): traduce `api.json` a modelos y precios del dominio.
// Puro, sin I/O. Campos nuevos se ignoran; una entrada sin la forma esperada se descarta y se cuenta.
import { z } from "zod";
import type {
  CatalogModel,
  CatalogPrice,
  PriceCatalog,
  PriceComponents,
  SourceError,
} from "../../modules/pricing/index.ts";
import { err, ok, type Result } from "../../shared/kernel/index.ts";

const price = z.number().finite().nonnegative();

const costSchema = z.object({
  input: price,
  output: price,
  cache_read: price.optional(),
  cache_write: price.optional(),
  reasoning: price.optional(),
  context_over_200k: z.unknown().optional(),
  tiers: z.unknown().optional(),
});

const modelSchema = z.object({
  name: z.string().min(1),
  open_weights: z.boolean().optional(),
  limit: z.object({ context: z.number().int().positive().optional() }).optional(),
  cost: costSchema.optional(),
  canonical_model_id: z.string().includes("/").optional(),
});

const rootSchema = z.record(
  z.string(),
  z.object({ models: z.record(z.string(), z.unknown()) }).loose(),
);

/** Número JSON → decimal con punto, sin notación científica (`1e-7` → `0.0000001`). */
export const decimalOf = (n: number): string => {
  const text = String(n);
  if (!/e/i.test(text)) return text;
  return n.toFixed(20).replace(/\.?0+$/, "");
};

const optionalDecimal = (n: number | undefined): string | null =>
  n === undefined ? null : decimalOf(n);

const componentsOf = (cost: z.infer<typeof costSchema>): PriceComponents => ({
  input: decimalOf(cost.input),
  output: decimalOf(cost.output),
  cacheRead: optionalDecimal(cost.cache_read),
  cacheWrite: optionalDecimal(cost.cache_write),
  // models.dev no publica la escritura de caché de 1 h: la valoración usa 2 × input (06).
  cacheWrite1h: null,
  reasoning: optionalDecimal(cost.reasoning),
  over200k: cost.context_over_200k ?? null,
  tiers: cost.tiers ?? null,
});

export const translateModelsDev = (body: unknown): Result<PriceCatalog, SourceError> => {
  const root = rootSchema.safeParse(body);
  if (!root.success) {
    return err({ kind: "invalid_format", reason: "models.dev: no es un mapa de proveedores" });
  }
  const models: CatalogModel[] = [];
  const prices: CatalogPrice[] = [];
  let skipped = 0;
  for (const [provider, { models: entries }] of Object.entries(root.data)) {
    for (const [modelKey, raw] of Object.entries(entries)) {
      const parsed = modelSchema.safeParse(raw);
      if (!parsed.success) {
        skipped++;
        continue;
      }
      const m = parsed.data;
      models.push({
        provider,
        modelKey,
        canonicalRaw: m.canonical_model_id ?? `${provider}/${modelKey}`,
        canonicalDeclared: m.canonical_model_id !== undefined,
        name: m.name,
        openWeights: m.open_weights ?? false,
        contextWindow: m.limit?.context ?? null,
        priced: (m.cost?.input ?? 0) > 0 || (m.cost?.output ?? 0) > 0,
      });
      if (m.cost) prices.push({ provider, modelKey, components: componentsOf(m.cost) });
    }
  }
  if (models.length === 0) {
    return err({ kind: "invalid_format", reason: "models.dev: ningún modelo reconocible" });
  }
  return ok({ models, prices, skipped });
};
