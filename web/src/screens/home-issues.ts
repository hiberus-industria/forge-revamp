// Tu trabajo (D36, visual-direction § Tu trabajo): titular de la semana, acción principal y el trazo
// de cada issue (D165), sin React.
import type { components } from "../api/schema.gen.ts";
import {
  addIsoDays,
  formatEuro,
  formatEuros,
  formatMinutes,
  formatWeekdayDay,
  type IsoDay,
  monthName,
  parseIsoDay,
  roundEuros,
  weekdayIndex,
} from "../locale.ts";

export type HomeDashboard = components["schemas"]["HomeDashboard"];
export type WeekIssue = components["schemas"]["WeekIssue"];

const sum = (items: readonly WeekIssue[]): number =>
  items.reduce((total, i) => total + roundEuros(i.costEur), 0);

const issues = (n: number) => (n === 1 ? "una issue" : `${n} issues`);

/** El titular de la semana (11 § 5): entregas, lo que llevas en curso o «Nada esta semana.». */
export const homeHeadline = (
  items: readonly WeekIssue[],
): { title: string; lead: string | null } => {
  const delivered = items.filter((i) => i.delivered);
  const ongoing = items.filter((i) => !i.delivered);
  if (delivered.length > 0) {
    return {
      title: `Entregaste ${issues(delivered.length)} por ${formatEuro(sum(delivered))}.`,
      lead:
        ongoing.length > 0
          ? `Y llevas ${formatEuro(sum(ongoing))} en ${issues(ongoing.length)} en curso.`
          : null,
    };
  }
  if (ongoing.length > 0) {
    return {
      title: `Llevas ${formatEuro(sum(ongoing))} en ${issues(ongoing.length)} en curso.`,
      lead: null,
    };
  }
  return { title: "Nada esta semana.", lead: null };
};

/** La acción principal: confirmar el día pendiente más antiguo o revisar un envío rechazado. */
export const pendingAction = (
  pending: HomeDashboard["pending"],
): { day: IsoDay; label: string; note: string } | null => {
  const first = pending.unconfirmed[0];
  if (first) {
    const n = pending.unconfirmed.length;
    const what = `${formatMinutes(pending.minutes)} y ${formatEuros(pending.costEur)} sin enviar a Redmine.`;
    return {
      day: first,
      label: `Confirmar el ${formatWeekdayDay(first)}`,
      note: n === 1 ? what : `${n} días sin confirmar: ${what}`,
    };
  }
  const rejected = pending.rejected[0];
  if (rejected) {
    return {
      day: rejected,
      label: `Revisar el ${formatWeekdayDay(rejected)}`,
      note: "Redmine no aceptó parte de sus horas.",
    };
  }
  return null;
};

/** D164: «Cierre de noviembre en 3 días.», «Cierre de noviembre hoy.». */
export const closeNote = (close: HomeDashboard["close"]): string | null => {
  if (!close) return null;
  const month = monthName(Number(close.period.slice(5, 7)));
  if (close.daysLeft === 0) return `Cierre de ${month} hoy.`;
  return `Cierre de ${month} en ${close.daysLeft === 1 ? "1 día" : `${close.daysLeft} días`}.`;
};

/** «Tus issues, del 30 de noviembre a hoy». */
export const issuesTitle = (from: IsoDay, to: IsoDay, today: IsoDay): string => {
  const f = parseIsoDay(from);
  const t = parseIsoDay(to);
  const end = to === today ? "hoy" : `el ${t.day} de ${monthName(t.month)}`;
  return `Tus issues, del ${f.day} de ${monthName(f.month)} a ${end}`;
};

// ---- El trazo (visual-direction § El trazo de la issue)

export interface Axis {
  readonly days: readonly IsoDay[];
  /** Etiquetas del eje: cada lunes y hoy. */
  readonly labels: readonly { index: number; text: string; today: boolean }[];
  readonly weekends: readonly number[];
}

export const axis = (from: IsoDay, to: IsoDay, today: IsoDay): Axis => {
  const days: IsoDay[] = [];
  for (let d = from; d <= to; d = addIsoDays(d, 1)) days.push(d);
  const labels = days.flatMap((d, index) => {
    if (d === today) return [{ index, text: "hoy", today: true }];
    if (weekdayIndex(d) !== 0) return [];
    const c = parseIsoDay(d);
    return [
      {
        index,
        text: index === 0 ? `${c.day} ${monthName(c.month).slice(0, 3)}` : `lun ${c.day}`,
        today: false,
      },
    ];
  });
  const weekends = days.flatMap((d, i) => (weekdayIndex(d) >= 5 ? [i] : []));
  // Un lunes a menos de tres días de «hoy» se montaría sobre su etiqueta: manda «hoy».
  const todayAt = labels.find((l) => l.today)?.index;
  const readable = labels.filter(
    (l) => l.today || todayAt === undefined || Math.abs(l.index - todayAt) >= 3,
  );
  return { days, labels: readable, weekends };
};

export interface Bar {
  readonly index: number;
  /** Desplazamiento de las sesiones del mismo día (0, 1, 2…). */
  readonly stack: number;
  /** 0–1: alto relativo, más alta cuanto más costó (raíz, para que una cara no aplaste a las demás). */
  readonly height: number;
  readonly label: string;
}

/** Barras de las sesiones de todas las issues con una escala común (las barras se comparan). */
export const bars = (items: readonly WeekIssue[], days: readonly IsoDay[]): Map<string, Bar[]> => {
  const max = Math.max(0, ...items.flatMap((i) => i.sessions.map((s) => Number(s.costEur))));
  const index = new Map(days.map((d, i) => [d, i]));
  return new Map(
    items.map((item) => {
      const seen = new Map<number, number>();
      const list = item.sessions.flatMap((s) => {
        const i = index.get(s.day);
        if (i === undefined) return [];
        const stack = seen.get(i) ?? 0;
        seen.set(i, stack + 1);
        const height = max > 0 ? Math.sqrt(Number(s.costEur) / max) : 0;
        return [
          {
            index: i,
            stack,
            height,
            label: `Sesión del ${formatWeekdayDay(s.day)}, ${formatEuros(s.costEur)}`,
          },
        ];
      });
      return [item.id, list];
    }),
  );
};

/** La línea base: de la primera sesión a la última (o a hoy si sigue en curso). */
export const baseline = (
  list: readonly Bar[],
  days: number,
  delivered: boolean,
): { from: number; to: number } | null => {
  if (list.length === 0) return null;
  const from = Math.min(...list.map((b) => b.index));
  const to = delivered ? Math.max(...list.map((b) => b.index)) : days - 1;
  return { from, to };
};

/** Debajo del título: «picking #142, Feature». */
export const issueMeta = (i: WeekIssue): string =>
  `${i.repository.split("/").pop() ?? i.repository} #${i.number}, ${i.type ?? "Sin tipo"}`;

export const groupTotal = (items: readonly WeekIssue[]): string => formatEuro(sum(items));
