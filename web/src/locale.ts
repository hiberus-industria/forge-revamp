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

const EUROS = /^(-)?(\d+)(?:\.(\d+))?$/;

/**
 * Euros exactos de la API (`"175.943517"`, 6 decimales) redondeados a céntimos al presentar (D142):
 * al más cercano y los empates lejos de cero, como `round()` de Postgres. Sin pasar por coma flotante
 * antes de redondear, para que `0.125000` dé `0,13 €`.
 */
export const roundEuros = (text: string): number => {
  const match = EUROS.exec(text.trim());
  if (!match) return Number.NaN;
  const [, sign, whole = "0", fraction = ""] = match;
  // Milésimas truncadas: la tercera cifra decide (≥ 5 sube, lejos de cero); las demás no cuentan.
  const thousandths = BigInt(whole + fraction.padEnd(3, "0").slice(0, 3));
  const cents = thousandths / 10n + (thousandths % 10n >= 5n ? 1n : 0n);
  const value = Number(cents) / 100;
  return sign ? -value : value;
};

/** `"175.943517"` → `175,94 €`. */
export const formatEuros = (text: string): string => formatEuro(roundEuros(text));

/** Un día de la API (`2026-12-17`). */
export type IsoDay = string;

export const isoDay = (d: CivilDate): IsoDay =>
  `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;

export const parseIsoDay = (iso: IsoDay): CivilDate => {
  const [year, month, day] = iso.split("-").map(Number);
  return { year: year ?? 1970, month: month ?? 1, day: day ?? 1 };
};

export const addIsoDays = (iso: IsoDay, days: number): IsoDay =>
  isoDay(addDays(parseIsoDay(iso), days));

/** Lunes = 0 … domingo = 6. */
export const weekdayIndex = (iso: IsoDay): number => (toUtc(parseIsoDay(iso)).getUTCDay() + 6) % 7;

/** Lunes de la semana del día. */
export const mondayOf = (iso: IsoDay): IsoDay => addIsoDays(iso, -weekdayIndex(iso));

const WEEKDAY_NAMES = [
  "lunes",
  "martes",
  "miércoles",
  "jueves",
  "viernes",
  "sábado",
  "domingo",
] as const;

export const weekdayName = (iso: IsoDay): string => WEEKDAY_NAMES[weekdayIndex(iso)] ?? "";

/** «jueves 17», sin partirse. */
export const formatWeekdayDay = (iso: IsoDay): string =>
  `${weekdayName(iso)}\u00a0${parseIsoDay(iso).day}`;

/** «jue 17»: donde no cabe entero. */
export const formatShortWeekdayDay = (iso: IsoDay): string =>
  `${weekdayName(iso).slice(0, 3)}\u00a0${parseIsoDay(iso).day}`;

/** «Jueves, 17 de diciembre». */
export const formatDayTitle = (iso: IsoDay): string => {
  const d = parseIsoDay(iso);
  const name = weekdayName(iso);
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}, ${d.day} de ${monthName(d.month)}`;
};

/** «jueves 17 de diciembre». */
export const formatLongDay = (iso: IsoDay): string => {
  const d = parseIsoDay(iso);
  return `${weekdayName(iso)} ${d.day} de ${monthName(d.month)}`;
};

/** Minutos como horas del cuaderno: `450` → «7 h 30»; `15` → «0 h 15» (con espacios duros). */
export const formatMinutes = (minutes: number): string => {
  const sign = minutes < 0 ? "−" : "";
  const abs = Math.abs(minutes);
  // Espacios duros: «8 h 30» no se parte entre líneas (visual-direction § Reglas de detalle).
  return `${sign}${Math.floor(abs / 60)}\u00a0h\u00a0${String(abs % 60).padStart(2, "0")}`;
};

/** «7 h 30» para jornadas en horas decimales (8,5 → «8 h 30»). */
export const formatHours = (hours: number): string => formatMinutes(Math.round(hours * 60));

/** Hora en Madrid: «18:02». */
export const formatTime = (instant: Date): string =>
  new Intl.DateTimeFormat("es-ES", { timeZone: ZONE, hour: "2-digit", minute: "2-digit" }).format(
    instant,
  );

const integer = new Intl.NumberFormat("es-ES", { useGrouping: "always", maximumFractionDigits: 2 });

/** `1976` → «1.976». */
export const formatNumber = (value: number): string => integer.format(value);

/** «Marta», «Marta y Javier», «Marta, Javier y Ana». */
export const listOf = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} y ${items.at(-1)}`;
