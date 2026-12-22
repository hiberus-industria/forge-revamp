import type { components } from "../api/schema.gen.ts";
import type { DayBar } from "../components/day-bars.tsx";
import { formatEuros, monthName } from "../locale.ts";

export type HomeDashboard = components["schemas"]["HomeDashboard"];
export type MonthSpend = components["schemas"]["MonthSpend"];

/** Las columnas del mes: en tinta los días confirmados y rayados los que faltan por confirmar. */
export const spendBars = (spend: MonthSpend, today: string): DayBar[] => {
  const max = Math.max(0, ...spend.days.map((d) => Number(d.costEur)));
  const month = monthName(Number(spend.period.slice(5, 7)));
  return spend.days.map((d) => {
    const n = Number(d.day.slice(8, 10));
    const cost = Number(d.costEur);
    return {
      n,
      fill: cost > 0 ? (d.confirmed ? "ink" : "hatch") : "none",
      height: max > 0 ? cost / max : 0,
      today: d.day === today,
      label: `${n} de ${month}${cost > 0 ? `: ${formatEuros(d.costEur)}` : ""}`,
    };
  });
};

/** Si el mes tiene algo que enseñar: un uso valorado, aunque sea de céntimos. */
export const hasSpend = (spend: MonthSpend): boolean =>
  spend.days.some((d) => Number(d.costEur) > 0);

/** «Tu gasto en diciembre» o «Gasto en diciembre» en la semana de otra persona. */
export const spendTitle = (spend: Pick<MonthSpend, "period">, own = true): string =>
  `${own ? "Tu gasto" : "Gasto"} en ${monthName(Number(spend.period.slice(5, 7)))}`;

/** 11-insights § Tu gasto del mes: «A este ritmo, 284,21 € a fin de mes.» Sin rojo. */
export const forecastNote = (spend: MonthSpend): string | null =>
  spend.forecastEur !== null && hasSpend(spend)
    ? `A este ritmo, ${formatEuros(spend.forecastEur)} a fin de mes.`
    : null;
