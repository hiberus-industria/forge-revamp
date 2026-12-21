// Textos y cálculos de Cierre de mes (visual-direction § Cierre de mes, 11 § 5 y § 8, D50, D55,
// D103, D192–D194): sin React, para probarlos solos.
import type { components } from "../api/schema.gen.ts";
import {
  formatEuros,
  formatNumber,
  type IsoDay,
  isoDay,
  madridDate,
  monthName,
  parseIsoDay,
  roundEuros,
  weekdayIndex,
} from "../locale.ts";
import { toolName } from "./timesheet-model.ts";

export type PeriodSummary = components["schemas"]["PeriodSummary"];
export type PeriodChecklist = components["schemas"]["PeriodChecklist"];
export type CalendarDay = components["schemas"]["WorkCalendarYear"]["days"][number];
type Person = PeriodChecklist["people"][number];
type Warning = PeriodChecklist["warnings"][number];

const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const WORDS = ["cero", "un", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve"];
/** «un día», «tres días», «12 días». */
const days = (n: number): string => `${WORDS[n] ?? formatNumber(n)} ${n === 1 ? "día" : "días"}`;
const plural = (n: number, one: string, many: string) =>
  `${formatNumber(n)} ${n === 1 ? one : many}`;
/** «Ana», «Ana y Pablo», «Ana, Pablo y Javier». */
const listOf = (items: readonly string[]): string =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} y ${items[items.length - 1]}`;

/** `2026-12` → «diciembre». */
export const periodMonthName = (period: string): string => monthName(Number(period.slice(5, 7)));
const periodYear = (period: string): number => Number(period.slice(0, 4));

/** El mes siguiente a `period`: `2026-12` → `2027-01`. */
const nextPeriod = (period: string): string => {
  const year = periodYear(period);
  const month = Number(period.slice(5, 7));
  return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, "0")}`;
};

/** Días del mes (28–31). */
export const daysInPeriod = (period: string): number =>
  new Date(Date.UTC(periodYear(period), Number(period.slice(5, 7)), 0)).getUTCDate();

/**
 * El mes que se abre: el abierto más antiguo que ya terminó (el que toca cerrar, D192); si no hay
 * ninguno, el último cerrado; sin meses cerrados, el más reciente (el mes en curso). La API los da
 * del más reciente al más antiguo.
 */
export const pickPeriod = (items: readonly PeriodSummary[]): string | null => {
  const closeable = items.filter(
    (p) =>
      p.status === "open" &&
      p.closeBlockedBy !== "not_finished" &&
      p.closeBlockedBy !== "before_launch",
  );
  const oldestOpen = closeable[closeable.length - 1];
  if (oldestOpen) return oldestOpen.period;
  return items.find((p) => p.status === "closed")?.period ?? items[0]?.period ?? null;
};

/** El último mes cerrado: el único que se puede reabrir (D192). */
export const lastClosed = (items: readonly PeriodSummary[]): string | null =>
  items.find((p) => p.status === "closed")?.period ?? null;

/** «2 de diciembre»; con el año si no es el de hoy. */
export const formatInstantDay = (instant: string, today: IsoDay): string => {
  const d = madridDate(new Date(instant));
  const year = d.year === parseIsoDay(today).year ? "" : ` de ${d.year}`;
  return `${d.day} de ${monthName(d.month)}${year}`;
};

/** Nombre de pila, o el nombre completo si otra persona de la lista comparte el de pila. */
export const shortNames = (names: readonly string[]): Map<string, string> => {
  const first = (n: string) => n.split(/\s+/)[0] ?? n;
  const count = new Map<string, number>();
  for (const n of new Set(names)) count.set(first(n), (count.get(first(n)) ?? 0) + 1);
  return new Map(names.map((n) => [n, (count.get(first(n)) ?? 0) > 1 ? n : first(n)]));
};

const pendingPeople = (c: PeriodChecklist): Person[] =>
  c.people.filter((p) => p.unconfirmed.length > 0);
const pendingDays = (c: PeriodChecklist): number =>
  c.people.reduce((n, p) => n + p.unconfirmed.length, 0);

/** «Pablo y Javier»: quién tiene días sin confirmar, en el orden de la lista. */
const whoIsPending = (c: PeriodChecklist): string[] => {
  const people = pendingPeople(c);
  const names = shortNames(c.people.map((p) => p.name));
  return [...new Set(people.map((p) => names.get(p.name) ?? p.name))];
};

/** Lo que impide cerrar (D192): modelos sin decidir y usos sin valorar por otros motivos. */
export const blockers = (c: PeriodChecklist): { models: number; unvalued: number } => ({
  models: c.undecidedModels.length,
  unvalued: unvaluedOtherThanModels(c),
});

/**
 * Usos sin valorar que no esperan a un modelo sin decidir (esos se cuentan en sus filas de decisión).
 * Sin modelos por decidir, todos.
 */
export const unvaluedOtherThanModels = (c: PeriodChecklist): number =>
  c.undecidedModels.length === 0
    ? c.unvalued.total
    : Object.entries(c.unvalued.byReason)
        .filter(([reason]) => reason !== "model_pending")
        .reduce((n, [, v]) => n + v, 0);

/**
 * Titular y entradilla (11 § 5): lo que bloquea o que se puede cerrar, y quién tiene días sin
 * confirmar. `armed`: «Cerrar <mes>» ya enseñó cómo quedará el mes (D50).
 */
export const periodHeadline = (
  c: PeriodChecklist,
  armed: boolean,
): { title: string; lead: string } => {
  const month = capital(periodMonthName(c.period));
  const pending = pendingDays(c);
  const names = whoIsPending(c);
  const who = listOf(names);
  const people = names.length;
  const whoLead = pending
    ? `${who} ${people === 1 ? "tiene" : "tienen"} ${days(pending)} sin confirmar.`
    : null;

  if (c.status === "closed") {
    const total = subscriptionsTotal(c);
    return {
      title: `${month} está cerrado.`,
      lead: `${formatEuros(total)} de IA en ${subscriptionCount(c)}. Ya puedes preparar los informes.`,
    };
  }
  if (c.closeBlockedBy === "not_finished") {
    const next = nextPeriod(c.period);
    return {
      title: `${month} se podrá cerrar a partir del 1 de ${periodMonthName(next)}.`,
      lead: whoLead ?? "De momento, todo está confirmado.",
    };
  }
  if (c.closeBlockedBy === "previous_open") {
    return {
      title: `${month} se podrá cerrar cuando se cierre el mes anterior.`,
      lead: whoLead ?? "Lo demás está confirmado.",
    };
  }
  const block = blockers(c);
  if (block.models > 0) {
    return {
      title: `${month} se puede cerrar en cuanto decidas ${block.models === 1 ? "un modelo" : `${formatNumber(block.models)} modelos`}.`,
      lead: whoLead ?? "Lo demás está confirmado y valorado.",
    };
  }
  if (block.unvalued > 0) {
    return {
      title: `${month} se puede cerrar en cuanto se valoren ${plural(block.unvalued, "uso", "usos")}.`,
      lead: whoLead ?? "Lo demás está confirmado.",
    };
  }
  if (armed && pending) {
    return {
      title: `Así quedará ${periodMonthName(c.period)} si lo cierras ahora.`,
      lead: `${pending === 1 ? "El día" : `Los ${days(pending)}`} de ${who} se ${pending === 1 ? "queda" : "quedan"} como ${pending === 1 ? "está" : "están"}, sin horas en Redmine.`,
    };
  }
  if (pending) {
    return {
      title: `${month} se puede cerrar, con ${days(pending)} sin confirmar.`,
      lead: `Son de ${who}; aún pueden confirmarlos.`,
    };
  }
  return {
    title: `${month} está listo para cerrar.`,
    lead: "Todo confirmado y valorado. Al cerrar, sus cifras pasan a ser definitivas.",
  };
};

/** La nota bajo «Cerrar <mes>»: el motivo si está desactivado (DESIGN.md › Botón deshabilitado). */
export const closeNote = (c: PeriodChecklist, armed: boolean): string => {
  switch (c.closeBlockedBy) {
    case "not_finished":
      return `${capital(periodMonthName(c.period))} aún no ha terminado.`;
    case "before_launch":
      return "Es anterior al lanzamiento de Forge.";
    case "previous_open":
      return "Primero, el mes anterior.";
    case "blocked": {
      const b = blockers(c);
      if (b.models > 0)
        return b.models === 1 ? "Primero, el modelo de abajo." : "Primero, los modelos de abajo.";
      return "Primero, los usos sin valorar de abajo.";
    }
    default:
      break;
  }
  if (pendingDays(c) > 0 && !armed) return "Antes de cerrar, verás cómo queda.";
  return `Las cifras de ${periodMonthName(c.period)} pasan a ser definitivas.`;
};

/** Se puede pulsar «Cerrar <mes>» (el servidor lo comprueba otra vez al cerrar). */
export const canClose = (c: PeriodChecklist): boolean =>
  c.status === "open" && c.closeBlockedBy === null;

/** Pulsar «Cerrar <mes>» primero enseña cómo quedará si hay días sin confirmar (D50). */
export const closeNeedsPreview = (c: PeriodChecklist): boolean => pendingDays(c) > 0;

// ——— Días confirmados por persona ———

export type CellKind =
  /** Uso confirmado: tinta. */
  | "confirmed"
  /** Uso sin confirmar: rayado (y rojo en el eje). */
  | "unconfirmed"
  /** Uso sin confirmar que se cierra (o se cerró) así: cuadro hueco. */
  | "hollow"
  /** Laborable sin uso: raya baja. */
  | "idle"
  /** Fin de semana, festivo, futuro o fuera del mes: en blanco. */
  | "blank";

export interface DayCell {
  readonly day: number;
  readonly kind: CellKind;
}

/** Los laborables del mes según el calendario (D108); sin calendario, de lunes a viernes. */
const workdaysOf = (period: string, calendar: readonly CalendarDay[]): Set<IsoDay> => {
  const out = new Set<IsoDay>();
  const known = new Map(calendar.map((d) => [d.day, d]));
  for (let day = 1; day <= daysInPeriod(period); day++) {
    const iso = `${period}-${String(day).padStart(2, "0")}`;
    const entry = known.get(iso);
    const work = entry ? entry.hours > 0 : weekdayIndex(iso) < 5;
    if (work) out.add(iso);
  }
  return out;
};

/** La tira de 31 celdas de una persona (DESIGN.md › Tira del mes). */
export const personCells = (input: {
  period: string;
  person: Pick<Person, "confirmed" | "unconfirmed">;
  calendar: readonly CalendarDay[];
  today: IsoDay;
  /** El mes está cerrado o se enseña cómo quedará: lo sin confirmar pasa a cuadro hueco. */
  hollow: boolean;
}): DayCell[] => {
  const { period, person, today } = input;
  const workdays = workdaysOf(period, input.calendar);
  const confirmed = new Set(person.confirmed);
  const unconfirmed = new Set(person.unconfirmed);
  const last = daysInPeriod(period);
  return Array.from({ length: 31 }, (_, i): DayCell => {
    const day = i + 1;
    if (day > last) return { day, kind: "blank" };
    const iso = `${period}-${String(day).padStart(2, "0")}`;
    if (unconfirmed.has(iso)) return { day, kind: input.hollow ? "hollow" : "unconfirmed" };
    if (confirmed.has(iso)) return { day, kind: "confirmed" };
    if (iso > today) return { day, kind: "blank" };
    return { day, kind: workdays.has(iso) ? "idle" : "blank" };
  });
};

/** Números del eje: el 1 y los lunes («lun 7»); los no laborables, atenuados; hoy, subrayado. */
export const axisDays = (
  period: string,
  calendar: readonly CalendarDay[],
  today: IsoDay,
): { day: number; label: string; off: boolean; today: boolean }[] => {
  const workdays = workdaysOf(period, calendar);
  const last = daysInPeriod(period);
  return Array.from({ length: 31 }, (_, i) => {
    const day = i + 1;
    if (day > last) return { day, label: "", off: true, today: false };
    const iso = `${period}-${String(day).padStart(2, "0")}`;
    const monday = weekdayIndex(iso) === 0;
    return {
      day,
      label: monday ? `lun ${day}` : day === 1 ? "1" : "",
      off: !workdays.has(iso),
      today: iso === today,
    };
  });
};

/** «el 22», «el 22 y el 23», «el 3, el 4 y el 7». */
export const dayList = (isoDays: readonly IsoDay[]): string =>
  listOf([...isoDays].sort().map((d) => `el ${parseIsoDay(d).day}`));

export interface PersonRow {
  readonly key: string;
  readonly name: string;
  /** «19 de 19 días». */
  readonly count: string;
  readonly cells: readonly DayCell[];
  /** Fila subrayada: se cierra sin sus días (vista previa, D50). */
  readonly selected: boolean;
  readonly notes: readonly { text: string; tone: "red" | "graphite" | "ink"; health?: boolean }[];
}

/** «Portátil de Ana sin conexión desde el 15.» o «opencode en pausa desde el 28: llegará como ajuste.» */
export const warningText = (w: Warning, period: string): string => {
  const when = sinceDay(w.since, period);
  return w.kind === "offline"
    ? `${w.deviceLabel} sin conexión desde ${when}.`
    : `${w.toolKind ? toolName(w.toolKind) : "Una herramienta"} en pausa desde ${when}: llegará como ajuste.`;
};

/** «el 15» dentro del mes; «el 28 de noviembre» si es de antes. */
const sinceDay = (instant: string, period: string): string => {
  const since = madridDate(new Date(instant));
  const inMonth = isoDay(since).slice(0, 7) === period;
  return inMonth ? `el ${since.day}` : `el ${since.day} de ${monthName(since.month)}`;
};

/**
 * Los avisos de una persona, uno por línea; varios del mismo tipo, en una: «3 dispositivos sin
 * conexión desde el 10.» (el detalle está en Salud).
 */
export const warningLines = (warnings: readonly Warning[], period: string): string[] =>
  (["offline", "paused"] as const).flatMap((kind) => {
    const list = warnings.filter((w) => w.kind === kind);
    const first = list[0];
    if (!first) return [];
    if (list.length === 1) return [warningText(first, period)];
    const earliest = list.map((w) => w.since).sort()[0] ?? first.since;
    const when = sinceDay(earliest, period);
    return kind === "offline"
      ? [`${list.length} dispositivos sin conexión desde ${when}.`]
      : [`${list.length} herramientas en pausa desde ${when}: llegarán como ajuste.`];
  });

/**
 * Una fila por persona con uso en el mes y, al final, quien solo tiene un aviso (sin uso). Al margen,
 * los días que faltan en rojo (11 § 8) y los avisos de dispositivo o herramienta en grafito.
 */
export const personRows = (input: {
  checklist: PeriodChecklist;
  calendar: readonly CalendarDay[];
  today: IsoDay;
  armed: boolean;
}): PersonRow[] => {
  const { checklist: c, armed } = input;
  const closed = c.status === "closed";
  const people: Person[] = [...c.people];
  for (const w of c.warnings) {
    if (!people.some((p) => p.personId === w.personId)) {
      people.push({
        personId: w.personId,
        name: w.personName,
        confirmed: [],
        unconfirmed: [],
      });
    }
  }
  return people.map((p) => {
    const used = p.confirmed.length + p.unconfirmed.length;
    const pending = p.unconfirmed.length;
    const notes: PersonRow["notes"][number][] = [];
    if (pending) {
      const list = dayList(p.unconfirmed);
      notes.push(
        closed
          ? { text: `Se cerró sin confirmar ${list}.`, tone: "graphite" }
          : armed
            ? { text: `Se cierra sin ${list}.`, tone: "ink" }
            : { text: `${pending === 1 ? "Falta" : "Faltan"} ${list}.`, tone: "red" },
      );
    }
    const warnings = c.warnings.filter((w) => w.personId === p.personId);
    for (const text of warningLines(warnings, c.period)) {
      notes.push({ text, tone: "graphite", health: true });
    }
    return {
      key: p.personId,
      name: p.name,
      count: `${formatNumber(p.confirmed.length)} de ${plural(used, "día", "días")}`,
      cells: personCells({
        period: c.period,
        person: p,
        calendar: input.calendar,
        today: input.today,
        hollow: closed || armed,
      }),
      selected: armed && pending > 0,
      notes,
    };
  });
};

// ——— Total por suscripción ———

const usd = new Intl.NumberFormat("es-ES", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  useGrouping: "always",
});
/** `"279.850000"` → «279,85 $». */
export const formatUsd = (text: string): string => `${usd.format(roundEuros(text))}\u00a0$`;
const signed = (text: string): string =>
  roundEuros(text) >= 0 ? `+${formatEuros(text)}` : formatEuros(text);

export const subscriptionsTotal = (c: PeriodChecklist): string =>
  c.subscriptions.reduce((sum, s) => sum + Number(s.costEur), 0).toFixed(6);

const COUNT_WORDS = ["", "una", "dos", "tres", "cuatro", "cinco"];
const subscriptionCount = (c: PeriodChecklist): string => {
  const n = c.subscriptions.length;
  return `${COUNT_WORDS[n] ?? formatNumber(n)} ${n === 1 ? "suscripción" : "suscripciones"}`;
};

/** «Diciembre, de momento 2.743,90 € en tres suscripciones» (definitivo: sin «de momento»). */
export const subscriptionsTitle = (c: PeriodChecklist): string => {
  const month = capital(periodMonthName(c.period));
  if (c.subscriptions.length === 0) return `${month}, sin uso de IA`;
  const lead = c.status === "closed" ? `${month}, ` : `${month}, de momento `;
  return `${lead}${formatEuros(subscriptionsTotal(c))} en ${subscriptionCount(c)}`;
};

export interface SubscriptionRow {
  readonly key: string;
  readonly name: string;
  readonly meta: string;
  readonly eur: string;
  readonly usd: string;
  /** Ancho de la barra sobre la mayor (0–100). */
  readonly bar: number;
  readonly adjustment: boolean;
  readonly note: string;
}

/**
 * Una fila por suscripción (euros y dólares, D55) con sus usos sin precio (D103) y, como filas más,
 * los ajustes de meses anteriores que publica este cierre (D194).
 */
export const subscriptionRows = (c: PeriodChecklist): SubscriptionRow[] => {
  const max = Math.max(
    ...c.subscriptions.map((s) => Math.abs(Number(s.costEur))),
    ...c.adjustments.map((a) => Math.abs(Number(a.costEur))),
    0,
  );
  const bar = (eur: string) => (max > 0 ? Math.max(0.4, (Math.abs(Number(eur)) / max) * 100) : 0);
  const subs = c.subscriptions.map(
    (s): SubscriptionRow => ({
      key: s.subscriptionId,
      name: s.name,
      meta:
        s.unit === "credits"
          ? `${formatNumber(Math.round(Number(s.units)))} créditos`
          : plural(s.events, "uso", "usos"),
      eur: formatEuros(s.costEur),
      usd: formatUsd(s.costUsd),
      bar: bar(s.costEur),
      adjustment: false,
      note:
        s.unpricedEvents > 0
          ? `${plural(s.unpricedEvents, "uso sin precio", "usos sin precio")}, a 0\u00a0€.`
          : "",
    }),
  );
  const adjustments = c.adjustments.map(
    (a): SubscriptionRow => ({
      key: `${a.adjustsPeriod}|${a.subscriptionId}`,
      name: `Ajuste de ${periodMonthName(a.adjustsPeriod)}`,
      meta: a.name,
      eur: signed(a.costEur),
      usd: formatUsd(a.costUsd),
      bar: bar(a.costEur),
      adjustment: true,
      note: `${plural(a.events, "uso", "usos")} que cambiaron tras cerrar ${periodMonthName(a.adjustsPeriod)}.`,
    }),
  );
  return [...subs, ...adjustments];
};

// ——— Meses cerrados ———

export interface HistoryRow {
  readonly period: string;
  readonly month: string;
  readonly version: string;
  readonly what: string;
  /** Tiene informes (está cerrado). */
  readonly reports: boolean;
}

/** «por ti» si lo hizo quien mira. */
const by = (who: string | null, me: string): string =>
  !who ? "" : who === me ? " por ti" : ` por ${who}`;

/** Los meses que se cerraron alguna vez, del más reciente al más antiguo. */
export const historyRows = (
  items: readonly PeriodSummary[],
  me: string,
  today: IsoDay,
): HistoryRow[] =>
  items
    .filter((p) => p.snapshotVersion > 0)
    .map((p) => {
      const year =
        periodYear(p.period) === parseIsoDay(today).year ? "" : ` de ${periodYear(p.period)}`;
      const month = `${capital(periodMonthName(p.period))}${year}`;
      const reopened =
        p.reopenedAt && p.reopenReason
          ? `Reabierto el ${formatInstantDay(p.reopenedAt, today)}${by(p.reopenedBy, me)}: «${p.reopenReason}».`
          : "";
      if (p.status === "open") {
        return { period: p.period, month, version: "abierto", what: reopened, reports: false };
      }
      const closed = p.closedAt
        ? `Cerrado el ${formatInstantDay(p.closedAt, today)}${by(p.closedBy, me)}.`
        : "Cerrado.";
      return {
        period: p.period,
        month,
        version: `versión ${p.snapshotVersion}`,
        what: reopened ? `${closed} ${reopened}` : closed,
        reports: true,
      };
    });

/** El día de hoy en Madrid. */
export const todayIso = (now: Date = new Date()): IsoDay => isoDay(madridDate(now));
