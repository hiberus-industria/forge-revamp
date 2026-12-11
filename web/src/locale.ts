// Formato de la UI en es-ES (DESIGN.md › Typography): `1.234,56 €`, días en Europe/Madrid.
const euro = new Intl.NumberFormat("es-ES", {
  style: "currency",
  currency: "EUR",
  useGrouping: "always",
});

export const formatEuro = (amount: number): string => euro.format(amount);

/** El «día» de Forge es la fecha en Madrid (AGENTS.md › Convenciones). */
export const ZONE = "Europe/Madrid";

/** Fecha civil (sin hora) en UTC a medianoche, para contar días sin saltos de horario. */
export interface CivilDate {
  readonly year: number;
  /** 1–12. */
  readonly month: number;
  readonly day: number;
}

const parts = new Intl.DateTimeFormat("en-CA", {
  timeZone: ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export const madridDate = (instant: Date): CivilDate => {
  const [year, month, day] = parts.format(instant).split("-").map(Number);
  return { year: year ?? 1970, month: month ?? 1, day: day ?? 1 };
};

const toUtc = (d: CivilDate): Date => new Date(Date.UTC(d.year, d.month - 1, d.day));
const fromUtc = (d: Date): CivilDate => ({
  year: d.getUTCFullYear(),
  month: d.getUTCMonth() + 1,
  day: d.getUTCDate(),
});
const addDays = (d: CivilDate, days: number): CivilDate =>
  fromUtc(new Date(toUtc(d).getTime() + days * 86_400_000));

/** Lunes y viernes de la semana laboral que contiene `date` (un sábado o domingo: la que acaba). */
export const workWeek = (date: CivilDate): { monday: CivilDate; friday: CivilDate } => {
  const weekday = (toUtc(date).getUTCDay() + 6) % 7; // 0 = lunes
  const monday = addDays(date, -weekday);
  return { monday, friday: addDays(monday, 4) };
};

const MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
] as const;

export const monthName = (month: number): string => MONTHS[month - 1] ?? "";

/** «Semana del 7 al 11 de diciembre»; si cambia de mes, «del 29 de diciembre al 2 de enero». */
export const formatWeek = (week: { monday: CivilDate; friday: CivilDate }): string => {
  const { monday, friday } = week;
  const end = `${friday.day} de ${monthName(friday.month)}`;
  const start =
    monday.month === friday.month ? `${monday.day}` : `${monday.day} de ${monthName(monday.month)}`;
  return `Semana del ${start} al ${end}`;
};

/** «Diciembre de 2026». */
export const formatMonth = (date: CivilDate): string => {
  const name = monthName(date.month);
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} de ${date.year}`;
};
