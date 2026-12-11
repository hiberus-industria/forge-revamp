import { addDays, type Day, daysBetween } from "../../../shared/kernel/index.ts";

/** Tipo de referencia que publica el BCE un día hábil: 1 EUR = `eurUsd` USD. */
export interface PublishedRate {
  readonly day: Day;
  readonly eurUsd: string;
}

/**
 * Tipo de cambio de un día (06 § Conversión a EUR): 1 USD = `usdEur` EUR, con 6 decimales.
 * `published`: el BCE lo publicó ese día. `carried`: fin de semana, festivo o el día de hoy antes de
 * que publique; vale el último publicado y lo sustituye el publicado si llega (D137).
 */
export interface FxRate {
  readonly day: Day;
  readonly usdEur: string;
  readonly source: "published" | "carried";
}

const SCALE = 6;
const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

/**
 * `1 / eurUsd` con 6 decimales, redondeado al más cercano. `null` si el valor no es un decimal
 * positivo (la ACL ya lo valida; aquí no se confía).
 */
export const usdEurOf = (eurUsd: string): string | null => {
  const match = DECIMAL.exec(eurUsd.trim());
  if (!match) return null;
  const [, whole = "0", fraction = ""] = match;
  const denominator = BigInt(whole + fraction);
  if (denominator === 0n) return null;
  // 1 / (d / 10^f) con 6 decimales = 10^(f+6) / d; se redondea sumando la mitad del divisor.
  const numerator = 10n ** BigInt(fraction.length + SCALE);
  const micros = (numerator * 2n + denominator) / (denominator * 2n);
  const digits = micros.toString().padStart(SCALE + 1, "0");
  return `${digits.slice(0, -SCALE)}.${digits.slice(-SCALE)}`;
};

/**
 * Un tipo por día de `from` a `to` (ambos incluidos): el publicado ese día o, si no hay, el último
 * publicado antes. Los días anteriores al primer publicado que se conoce no salen: quien llama pide
 * a la fuente unos días antes de `from` para cubrir un fin de semana o un festivo al principio.
 */
export const fillFxDays = (published: readonly PublishedRate[], from: Day, to: Day): FxRate[] => {
  const byDay = new Map<Day, string>();
  for (const p of published) {
    const rate = usdEurOf(p.eurUsd);
    if (rate !== null) byDay.set(p.day, rate);
  }
  const sorted = [...byDay.keys()].sort();
  let last: string | null = null;
  for (const d of sorted) if (d < from) last = byDay.get(d) ?? last;
  const rates: FxRate[] = [];
  for (const day of daysBetween(from, to)) {
    const today = byDay.get(day);
    if (today !== undefined) {
      last = today;
      rates.push({ day, usdEur: today, source: "published" });
    } else if (last !== null) {
      rates.push({ day, usdEur: last, source: "carried" });
    }
  }
  return rates;
};

/** Días sin tipo entre `from` y `to` (ambos incluidos), dados los días que sí lo tienen. */
export const missingFxDays = (have: ReadonlySet<Day>, from: Day, to: Day): Day[] =>
  daysBetween(from, to).filter((d) => !have.has(d));

/** Margen que se pide a la fuente antes del primer día, para tener un publicado del que arrastrar. */
export const FX_LOOKBACK_DAYS = 10;

export const fxFetchFrom = (from: Day): Day => addDays(from, -FX_LOOKBACK_DAYS);
