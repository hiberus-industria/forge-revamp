import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import {
  addDays,
  type Day,
  err,
  ok,
  parseDay,
  type Result,
  type WorkCalendar,
  type WorkCalendarYear,
  workCalendar,
} from "../kernel/index.ts";

/** `server/config/work-calendar/`: junto a `src/` en el repo y en la imagen (`/app/config`). */
export const WORK_CALENDAR_DIR = join(import.meta.dirname, "../../../config/work-calendar");

const hours = z.number().min(0).max(24);
const day = z.preprocess(
  (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v),
  z.string().refine((s) => parseDay(s) !== null, "fecha no válida"),
);

const file = z.object({
  year: z.number().int().min(2000).max(2100),
  default_hours: z.object({
    mon: hours,
    tue: hours,
    wed: hours,
    thu: hours,
    fri: hours,
    sat: hours,
    sun: hours,
  }),
  reduced_hours: hours,
  expected_monthly_hours: z.record(z.string().regex(/^(?:[1-9]|1[0-2])$/), z.number().min(0)),
  holidays: z.record(z.string(), z.unknown()),
  reduced: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}(?:\.\.\d{4}-\d{2}-\d{2})?$/)),
});

export interface WorkCalendarFileError {
  readonly kind: "invalid_config";
  readonly issues: readonly string[];
}

/** Lee un año y comprueba sus horas de cada mes contra los totales de RRHH (D108). */
export const parseWorkCalendarYear = (
  name: string,
  text: string,
): Result<WorkCalendarYear, WorkCalendarFileError> => {
  // `yaml` lee las fechas sin comillas como texto (esquema core): las claves de `holidays` también.
  const parsed = file.safeParse(parse(text));
  if (!parsed.success) {
    return err({
      kind: "invalid_config",
      issues: parsed.error.issues.map((i) => `${name}: ${i.path.join(".")}: ${i.message}`),
    });
  }
  const f = parsed.data;
  const issues: string[] = [];
  const holidays = new Set<Day>();
  for (const key of Object.keys(f.holidays)) {
    const d = day.safeParse(key);
    if (d.success && key.startsWith(`${f.year}-`)) holidays.add(key as Day);
    else issues.push(`${name}: festivo ${key} no es una fecha de ${f.year}`);
  }
  const reduced = new Set<Day>();
  for (const range of f.reduced) {
    const [from, to = from] = range.split("..") as [Day, Day?];
    if (!parseDay(from) || !parseDay(to) || from > to) {
      issues.push(`${name}: rango reducido ${range} no válido`);
      continue;
    }
    for (let d = from; d <= to; d = addDays(d, 1)) reduced.add(d);
  }
  const h = f.default_hours;
  const year: WorkCalendarYear = {
    year: f.year,
    defaultHours: [h.mon, h.tue, h.wed, h.thu, h.fri, h.sat, h.sun],
    reducedHours: f.reduced_hours,
    holidays,
    reduced,
  };
  const calendar = workCalendar([year]);
  for (const [month, expected] of Object.entries(f.expected_monthly_hours)) {
    const period = `${f.year}-${month.padStart(2, "0")}`;
    let total = 0;
    for (let d = `${period}-01` as Day; d.startsWith(period); d = addDays(d, 1)) {
      total += calendar.hoursOn(d);
    }
    if (Math.abs(total - expected) > 1e-9) {
      issues.push(`${name}: ${period} suma ${total} h y RRHH dice ${expected} h`);
    }
  }
  return issues.length > 0 ? err({ kind: "invalid_config", issues }) : ok(year);
};

/** Todos los años de la carpeta. Sin ninguno, la regla general de D84 (lunes a viernes). */
export const loadWorkCalendar = (
  dir: string = WORK_CALENDAR_DIR,
): Result<WorkCalendar, WorkCalendarFileError> => {
  const years: WorkCalendarYear[] = [];
  const issues: string[] = [];
  for (const name of readdirSync(dir).filter((n) => /^\d{4}\.yaml$/.test(n))) {
    const year = parseWorkCalendarYear(name, readFileSync(join(dir, name), "utf8"));
    if (year.ok) years.push(year.value);
    else issues.push(...year.error.issues);
  }
  return issues.length > 0 ? err({ kind: "invalid_config", issues }) : ok(workCalendar(years));
};
