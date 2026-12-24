import { BUSINESS_TIME_ZONE } from "./clock.ts";

/** Mes contable `AAAA-MM` en la zona de negocio (Europe/Madrid). */
export type Period = string & { readonly __brand: "Period" };

const PERIOD = /^(\d{4})-(0[1-9]|1[0-2])$/;

export const parsePeriod = (value: string): Period | null =>
  PERIOD.test(value) ? (value as Period) : null;

const formatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
});

/** Periodo al que pertenece un instante, según la hora de Madrid (no la UTC). */
export const periodOf = (instant: Date): Period => {
  const parts = formatter.formatToParts(instant);
  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  if (!year || !month)
    throw new Error(`No se pudo calcular el periodo de ${instant.toISOString()}`);
  return `${year}-${month}` as Period;
};

const split = (period: Period): [number, number] => {
  const [y, m] = period.split("-");
  return [Number(y), Number(m)];
};

export const nextPeriod = (period: Period): Period => {
  const [y, m] = split(period);
  return (m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`) as Period;
};

export const previousPeriod = (period: Period): Period => {
  const [y, m] = split(period);
  return (m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`) as Period;
};

export const comparePeriods = (a: Period, b: Period): number => (a < b ? -1 : a > b ? 1 : 0);

/** El mes es anterior al del lanzamiento: sus usos ya no están (D214). Sin fecha, ninguno lo es. */
export const isPeriodBeforeLaunch = (period: Period, launch: Period | null): boolean =>
  launch !== null && comparePeriods(period, launch) < 0;
