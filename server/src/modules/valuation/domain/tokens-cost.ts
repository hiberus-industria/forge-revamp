import {
  addDecimal,
  DECIMAL_ZERO,
  type Decimal,
  decimal,
  isPositive,
  mulDecimal,
  parseDecimal,
} from "../../../shared/kernel/index.ts";

/** Tokens de una llamada, disjuntos (D111). */
export interface Tokens {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite5m: number;
  readonly cacheWrite1h: number;
  readonly reasoning: number;
}

/**
 * Precio de un modelo en un proveedor, en USD por millón de tokens, tal y como lo guarda pricing
 * (decimales con punto; `over200k` y `tiers` con la forma de models.dev).
 */
export interface Price {
  readonly id: string;
  readonly input: string;
  readonly output: string;
  readonly cacheRead: string | null;
  readonly cacheWrite: string | null;
  readonly cacheWrite1h: string | null;
  readonly reasoning: string | null;
  readonly over200k: unknown;
  readonly tiers: unknown;
}

interface Components {
  readonly input: Decimal;
  readonly output: Decimal;
  readonly cacheRead: Decimal | null;
  readonly cacheWrite: Decimal | null;
  readonly cacheWrite1h: Decimal | null;
  readonly reasoning: Decimal | null;
}

/** Umbral de `context_over_200k` (06 § Valoración). */
export const OVER_200K = 200_000;

const MILLION_SCALE = 6;
const ONE_POINT_25 = decimal(125n, 2);
const TWO = decimal(2n);

const dec = (value: unknown): Decimal | null =>
  typeof value === "string" || typeof value === "number" ? parseDecimal(value) : null;

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** Componentes de un precio de models.dev (`cache_read`, `cache_write`…); `null` sin entrada y salida. */
const componentsOf = (value: unknown): Components | null => {
  const r = record(value);
  if (!r) return null;
  const input = dec(r.input);
  const output = dec(r.output);
  if (!input || !output) return null;
  return {
    input,
    output,
    cacheRead: dec(r.cache_read),
    cacheWrite: dec(r.cache_write),
    cacheWrite1h: dec(r.cache_write_1h),
    reasoning: dec(r.reasoning),
  };
};

const baseComponents = (price: Price): Components | null => {
  const input = parseDecimal(price.input);
  const output = parseDecimal(price.output);
  if (!input || !output) return null;
  const opt = (v: string | null) => (v === null ? null : parseDecimal(v));
  return {
    input,
    output,
    cacheRead: opt(price.cacheRead),
    cacheWrite: opt(price.cacheWrite),
    cacheWrite1h: opt(price.cacheWrite1h),
    reasoning: opt(price.reasoning),
  };
};

/**
 * El tramo que aplica a un prompt (06): de `tiers` (`{tier: {type: "context", size}}`), el de mayor
 * tamaño que el prompt supera; si no hay `tiers`, `context_over_200k` cuando pasa de 200.000. Al
 * superarlo, **todos** los componentes de la llamada usan el precio del tramo, como factura Anthropic.
 */
const tierFor = (price: Price, prompt: number): Components | null => {
  if (Array.isArray(price.tiers) && price.tiers.length > 0) {
    let best: { size: number; components: Components } | null = null;
    for (const entry of price.tiers) {
      const tier = record(record(entry)?.tier);
      const size = tier?.size;
      if (tier?.type !== "context" || typeof size !== "number" || prompt <= size) continue;
      const components = componentsOf(entry);
      if (components && (best === null || size > best.size)) best = { size, components };
    }
    return best?.components ?? null;
  }
  return prompt > OVER_200K ? componentsOf(price.over200k) : null;
};

/** Un precio vale si su entrada o su salida es mayor que 0 (06: «precio > 0»). */
export const isPriced = (price: Price): boolean => {
  const c = baseComponents(price);
  return c !== null && (isPositive(c.input) || isPositive(c.output));
};

/**
 * `tokensCost` (06 § Valoración): Σ tokens × precio / 1e6, exacto. Reglas de precio: `cacheWrite1h`
 * usa su componente o `2 × input`; `cacheWrite5m`, `cache_write` o `1.25 × input`; `reasoning`
 * sin precio propio, `output`; `cacheRead` sin precio, `input` (sin descuento que no se publica).
 * El *fast mode* (D57) multiplica todos los componentes. `null` si el precio no tiene entrada y salida.
 */
export const tokensCost = (
  tokens: Tokens,
  price: Price,
  fastMultiplier: string | null,
): Decimal | null => {
  const prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite5m + tokens.cacheWrite1h;
  const c = tierFor(price, prompt) ?? baseComponents(price);
  if (!c) return null;
  const rates: [number, Decimal][] = [
    [tokens.input, c.input],
    [tokens.output, c.output],
    [tokens.cacheRead, c.cacheRead ?? c.input],
    [tokens.cacheWrite5m, c.cacheWrite ?? mulDecimal(c.input, ONE_POINT_25)],
    [tokens.cacheWrite1h, c.cacheWrite1h ?? mulDecimal(c.input, TWO)],
    [tokens.reasoning, c.reasoning ?? c.output],
  ];
  let perMillion = DECIMAL_ZERO;
  for (const [count, rate] of rates) {
    if (count !== 0) perMillion = addDecimal(perMillion, mulDecimal(decimal(BigInt(count)), rate));
  }
  const usd = decimal(perMillion.value, perMillion.scale + MILLION_SCALE);
  if (fastMultiplier === null) return usd;
  const multiplier = parseDecimal(fastMultiplier);
  return multiplier ? mulDecimal(usd, multiplier) : usd;
};
