/**
 * Decimal exacto para la valoración (06): `value / 10^scale` con `value` entero. Multiplicar y
 * sumar no pierden nada; solo se redondea al guardar o al presentar (D142), al más cercano y los
 * empates lejos de cero, como `round()` de Postgres sobre `numeric`.
 */
export interface Decimal {
  readonly value: bigint;
  readonly scale: number;
}

const PLAIN = /^(-)?(\d+)(?:\.(\d+))?$/;

export const decimal = (value: bigint, scale = 0): Decimal => ({ value, scale });

export const DECIMAL_ZERO: Decimal = decimal(0n);

/**
 * Lee un decimal con punto (`"0.075"`, como lo devuelve Postgres) o un número de JS (los precios
 * de los tramos llegan como JSON). `null` si no es un número finito.
 */
export const parseDecimal = (input: string | number): Decimal | null => {
  let text: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) return null;
    // `1e-7` → `0.0000001`; 20 decimales sobran para cualquier precio por millón de tokens.
    text = Math.abs(input) < 1e-6 && input !== 0 ? input.toFixed(20) : String(input);
  } else {
    text = input.trim();
  }
  const match = PLAIN.exec(text);
  if (!match) return null;
  const [, sign, whole = "0", fraction = ""] = match;
  const value = BigInt(whole + fraction);
  return decimal(sign ? -value : value, fraction.length);
};

const align = (a: Decimal, b: Decimal): [bigint, bigint, number] => {
  const scale = Math.max(a.scale, b.scale);
  return [
    a.value * 10n ** BigInt(scale - a.scale),
    b.value * 10n ** BigInt(scale - b.scale),
    scale,
  ];
};

export const addDecimal = (a: Decimal, b: Decimal): Decimal => {
  const [x, y, scale] = align(a, b);
  return decimal(x + y, scale);
};

export const mulDecimal = (a: Decimal, b: Decimal): Decimal =>
  decimal(a.value * b.value, a.scale + b.scale);

export const isZero = (a: Decimal): boolean => a.value === 0n;

export const isPositive = (a: Decimal): boolean => a.value > 0n;

/** Cociente entero de `n / d` redondeado al más cercano, empates lejos de cero. */
const divRound = (n: bigint, d: bigint): bigint => {
  const negative = n < 0n !== d < 0n;
  const an = n < 0n ? -n : n;
  const ad = d < 0n ? -d : d;
  const q = (an * 2n + ad) / (ad * 2n);
  return negative ? -q : q;
};

/** `a` con `scale` decimales, redondeado. */
export const roundDecimal = (a: Decimal, scale: number): Decimal => {
  if (a.scale <= scale) return decimal(a.value * 10n ** BigInt(scale - a.scale), scale);
  return decimal(divRound(a.value, 10n ** BigInt(a.scale - scale)), scale);
};

/** `a / b` con `scale` decimales, redondeado. `null` si `b` es cero. */
export const divDecimal = (a: Decimal, b: Decimal, scale: number): Decimal | null => {
  if (b.value === 0n) return null;
  // a/b = (a.value / 10^a.scale) / (b.value / 10^b.scale); con `scale` decimales:
  // round(a.value × 10^(scale + b.scale) / (b.value × 10^a.scale)).
  const n = a.value * 10n ** BigInt(scale + b.scale);
  const d = b.value * 10n ** BigInt(a.scale);
  return decimal(divRound(n, d), scale);
};

/** Texto con punto y exactamente `scale` decimales (para `numeric(18,6)`), redondeando si hace falta. */
export const formatDecimal = (a: Decimal, scale: number): string => {
  const { value } = roundDecimal(a, scale);
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(scale + 1, "0");
  const whole = scale === 0 ? digits : digits.slice(0, -scale);
  const fraction = scale === 0 ? "" : `.${digits.slice(-scale)}`;
  return `${negative ? "-" : ""}${whole}${fraction}`;
};

/** Texto sin ceros sobrantes (`0.010000` → `0.01`), para guardar en `numeric` sin escala. */
export const plainDecimal = (a: Decimal): string => {
  const text = formatDecimal(a, a.scale);
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
};

export const compareDecimal = (a: Decimal, b: Decimal): number => {
  const [x, y] = align(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
};
