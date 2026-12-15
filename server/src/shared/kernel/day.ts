import { BUSINESS_TIME_ZONE } from "./clock.ts";

/**
 * Día civil `AAAA-MM-DD`. Sin hora ni zona: el día de un instante se calcula en la zona de negocio
 * (Europe/Madrid), como el periodo. Se compara como texto (el formato ordena igual que la fecha).
 */
export type Day = string & { readonly __brand: "Day" };

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `null` si no es una fecha real (`2026-02-30` no lo es). */
export const parseDay = (value: string): Day | null => {
  const match = DAY.exec(value);
  if (!match) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value
    ? null
    : (value as Day);
};

const formatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Día al que pertenece un instante, según la hora de Madrid. */
export const dayOf = (instant: Date): Day => formatter.format(instant) as Day;

const offsetFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIME_ZONE,
  timeZoneName: "longOffset",
});

/** Diferencia en ms entre la hora de Madrid y UTC en un instante (`GMT+01:00` → 3.600.000). */
const madridOffsetMs = (instant: Date): number => {
  const name = offsetFormatter.formatToParts(instant).find((p) => p.type === "timeZoneName");
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(name?.value ?? "");
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return (match[1] === "-" ? -minutes : minutes) * 60_000;
};

/** Instante en que empieza un día en Madrid (su medianoche), con horario de verano o sin él. */
export const startOfDay = (day: Day): Date => {
  const utcMidnight = Date.parse(`${day}T00:00:00Z`);
  // La medianoche nunca cae en el salto de hora (02:00/03:00): dos pasadas bastan.
  let at = utcMidnight - madridOffsetMs(new Date(utcMidnight));
  at = utcMidnight - madridOffsetMs(new Date(at));
  return new Date(at);
};

/** Día `n` días después (o antes, con `n` negativo). */
export const addDays = (day: Day, n: number): Day => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10) as Day;
};

/** Días de `from` a `to`, ambos incluidos; vacío si `from` va después de `to`. */
export const daysBetween = (from: Day, to: Day): Day[] => {
  const days: Day[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return days;
};

export const minDay = (a: Day, b: Day): Day => (a <= b ? a : b);

export const maxDay = (a: Day, b: Day): Day => (a >= b ? a : b);
