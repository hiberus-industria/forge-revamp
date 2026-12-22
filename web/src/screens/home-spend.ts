import type { components } from "../api/schema.gen.ts";
import { formatEuros, monthName } from "../locale.ts";

export type HomeDashboard = components["schemas"]["HomeDashboard"];
export type MonthSpend = components["schemas"]["MonthSpend"];

/**
 * Cómo se dibuja cada celda de la tira del mes (DESIGN.md › Tira del mes): con gasto, en tinta si el
 * día está confirmado y rayado si no; sin gasto, una raya en la pauta si era laborable, discontinua
 * si aún no ha llegado, y nada si no era laborable.
 */
export type CellKind = "confirmed" | "unconfirmed" | "empty" | "future" | "off";

export interface SpendCell {
  readonly n: number;
  readonly kind: CellKind;
  /** Alto de la barra, de 0 a 1 respecto al día de más gasto. */
  readonly height: number;
  readonly isToday: boolean;
  /** «1 de diciembre: 15,10 €». */
  readonly label: string;
}

/** Alto mínimo visible de una barra con gasto, como fracción del máximo. */
const MIN_HEIGHT = 4 / 52;

export const spendCells = (spend: MonthSpend, today: string): SpendCell[] => {
  const max = Math.max(0, ...spend.days.map((d) => Number(d.costEur)));
  const month = monthName(Number(spend.period.slice(5, 7)));
  return spend.days.map((d) => {
    const n = Number(d.day.slice(8, 10));
    const cost = Number(d.costEur);
    const spent = cost > 0;
    const kind: CellKind = spent
      ? d.confirmed
        ? "confirmed"
        : "unconfirmed"
      : d.day > today
        ? "future"
        : d.workingDay
          ? "empty"
          : "off";
    return {
      n,
      kind,
      height: spent && max > 0 ? Math.max(MIN_HEIGHT, cost / max) : 0,
      isToday: d.day === today,
      label: `${n} de ${month}${spent ? `: ${formatEuros(d.costEur)}` : ""}`,
    };
  });
};

/** Si el mes tiene algo que enseñar: un uso valorado, aunque sea de céntimos. */
export const hasSpend = (spend: MonthSpend): boolean =>
  spend.days.some((d) => Number(d.costEur) > 0);

/** «Tu gasto en diciembre, 175,94 €» (visual-direction § Tu trabajo). */
export const spendTitle = (spend: MonthSpend, own = true): string => {
  const month = monthName(Number(spend.period.slice(5, 7)));
  const what = own ? "Tu gasto" : "Gasto";
  return hasSpend(spend)
    ? `${what} en ${month}, ${formatEuros(spend.totalEur)}`
    : `${what} en ${month}`;
};

/** 11-insights § Tu gasto del mes: «A este ritmo, {mes} acabará en {importe}.» Sin rojo. */
export const forecastNote = (spend: MonthSpend): string | null =>
  spend.forecastEur !== null && hasSpend(spend)
    ? `A este ritmo, ${monthName(Number(spend.period.slice(5, 7)))} acabará en ${formatEuros(spend.forecastEur)}.`
    : null;
