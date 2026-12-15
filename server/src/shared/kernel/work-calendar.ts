import { addDays, type Day } from "./day.ts";
import type { Period } from "./period.ts";

/** Lunes = 0 … domingo = 6. */
type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Un año del calendario laboral (D108), ya leído de `server/config/work-calendar/<año>.yaml`. */
export interface WorkCalendarYear {
  readonly year: number;
  /** Horas de la regla general por día de la semana, de lunes a domingo (D84). */
  readonly defaultHours: readonly [number, number, number, number, number, number, number];
  /** Horas de un día de jornada reducida. */
  readonly reducedHours: number;
  readonly holidays: ReadonlySet<Day>;
  /** Días de jornada reducida (nunca se aplica a sábados ni domingos). */
  readonly reduced: ReadonlySet<Day>;
}

/** Qué jornada toca un día: festivo, jornada reducida, la regla general o día sin jornada (fin de semana). */
export type WorkDayKind = "holiday" | "reduced" | "regular" | "off";

/** Jornada de cada día (03 § shared/kernel). Prioridad: festivo > jornada reducida > regla general. */
export interface WorkCalendar {
  hoursOn(day: Day): number;
  kindOf(day: Day): WorkDayKind;
  isWorkingDay(day: Day): boolean;
  /** El `n`-ésimo día laborable del mes (1 = el primero); `null` si el mes no tiene tantos. */
  nthWorkingDay(period: Period, n: number): Day | null;
  /** Si el año tiene su fichero; sin él se aplica la regla general del último año, sin festivos. */
  covers(year: number): boolean;
}

/** Regla general de D84, sin ningún fichero: 8,5 h de lunes a jueves y 7 h los viernes. */
const D84_HOURS = [8.5, 8.5, 8.5, 8.5, 7, 0, 0] as const;

const weekdayOf = (day: Day): Weekday =>
  ((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) as Weekday;

export const workCalendar = (years: readonly WorkCalendarYear[]): WorkCalendar => {
  const byYear = new Map(years.map((y) => [y.year, y]));
  const latest = [...years].sort((a, b) => b.year - a.year)[0];
  const classify = (day: Day): { kind: WorkDayKind; hours: number } => {
    const weekday = weekdayOf(day);
    const year = byYear.get(Number(day.slice(0, 4)));
    const general = (year?.defaultHours ?? latest?.defaultHours ?? D84_HOURS)[weekday];
    if (year?.holidays.has(day)) return { kind: "holiday", hours: 0 };
    if (year && weekday < 5 && year.reduced.has(day)) {
      return { kind: "reduced", hours: year.reducedHours };
    }
    return { kind: general > 0 ? "regular" : "off", hours: general };
  };
  const hoursOn = (day: Day): number => classify(day).hours;
  return {
    hoursOn,
    kindOf: (day) => classify(day).kind,
    isWorkingDay: (day) => hoursOn(day) > 0,
    nthWorkingDay(period, n) {
      let seen = 0;
      for (let day = `${period}-01` as Day; day.startsWith(period); day = addDays(day, 1)) {
        if (hoursOn(day) > 0 && ++seen === n) return day;
      }
      return null;
    },
    covers: (year) => byYear.has(year),
  };
};
