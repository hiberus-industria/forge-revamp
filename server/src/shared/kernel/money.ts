import { err, ok, type Result } from "./result.ts";

export type Currency = "EUR" | "USD";

/**
 * Importe exacto con 6 decimales (como `numeric(18,6)` en Postgres), guardado en
 * millonésimas como `bigint` para no perder precisión con coma flotante.
 */
export interface Money {
  readonly micros: bigint;
  readonly currency: Currency;
}

const SCALE = 6;
const FACTOR = 10n ** BigInt(SCALE);
const DECIMAL = /^(-)?(\d+)(?:\.(\d{1,6}))?$/;

export const money = (micros: bigint, currency: Currency): Money => ({ micros, currency });

export const zero = (currency: Currency): Money => money(0n, currency);

/** Lee un decimal con punto (`"12.345678"`, como lo devuelve Postgres). Más de 6 decimales es un error. */
export const fromDecimal = (
  value: string,
  currency: Currency,
): Result<Money, "invalid_decimal"> => {
  const match = DECIMAL.exec(value.trim());
  if (!match) return err("invalid_decimal");
  const [, sign, whole = "0", fraction = ""] = match;
  const micros = BigInt(whole) * FACTOR + BigInt(fraction.padEnd(SCALE, "0"));
  return ok(money(sign ? -micros : micros, currency));
};

/** Decimal con punto y 6 decimales, apto para `numeric(18,6)`. */
export const toDecimal = (m: Money): string => {
  const negative = m.micros < 0n;
  const abs = negative ? -m.micros : m.micros;
  const whole = abs / FACTOR;
  const fraction = (abs % FACTOR).toString().padStart(SCALE, "0");
  return `${negative ? "-" : ""}${whole}.${fraction}`;
};

const sameCurrency = (a: Money, b: Money): void => {
  if (a.currency !== b.currency) {
    throw new Error(`No se pueden operar importes en ${a.currency} y ${b.currency}`);
  }
};

export const add = (a: Money, b: Money): Money => {
  sameCurrency(a, b);
  return money(a.micros + b.micros, a.currency);
};

export const subtract = (a: Money, b: Money): Money => {
  sameCurrency(a, b);
  return money(a.micros - b.micros, a.currency);
};

export const equals = (a: Money, b: Money): boolean =>
  a.currency === b.currency && a.micros === b.micros;
