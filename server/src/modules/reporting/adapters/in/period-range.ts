import { type Period, parsePeriod } from "../../../../shared/kernel/index.ts";
import { monthsOf, type PeriodRange } from "../../domain/projects.ts";

/** Como mucho un año por petición. */
const MAX_MONTHS = 12;

/** Lo que dice un 400 de `period`. */
export const PERIOD_RANGE_HELP = `period: AAAA-MM o AAAA-MM..AAAA-MM, hasta el mes en curso y como mucho ${MAX_MONTHS} meses`;

/**
 * El filtro de periodo de Proyectos y Equipo: `YYYY-MM` o `YYYY-MM..YYYY-MM` (09 § Periodos de los
 * filtros), sin meses futuros; sin él, el mes en curso.
 */
export const parsePeriodRange = (raw: string | undefined, current: Period): PeriodRange | null => {
  if (raw === undefined) return { from: current, to: current };
  const [a = "", b = a, ...rest] = raw.split("..");
  const from = parsePeriod(a);
  const to = parsePeriod(b);
  if (!from || !to || rest.length > 0 || from > to || to > current) return null;
  const range = { from, to };
  return monthsOf(range).length <= MAX_MONTHS ? range : null;
};
