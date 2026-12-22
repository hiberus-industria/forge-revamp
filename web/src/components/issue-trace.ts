// El trazo de la issue (visual-direction § El trazo de la issue), sin React: el calendario común,
// las barras de las sesiones, la línea base, los hitos de la PR y la banda de lo normal de su tipo.
// Lo usan Tu trabajo e Issues; la ficha dibuja el suyo, grande, con las mismas piezas.
import type { components } from "../api/schema.gen.ts";
import {
  addIsoDays,
  formatEuros,
  formatWeekdayDay,
  type IsoDay,
  isoDay,
  madridDate,
  monthName,
  parseIsoDay,
  weekdayIndex,
} from "../locale.ts";

export type Milestones = components["schemas"]["Milestones"];
export type TraceSession = components["schemas"]["TraceSession"];
export type UnitAnnotation = components["schemas"]["UnitAnnotation"];

/** Lo que el trazo necesita de una issue, venga de Tu trabajo o de Issues. */
export interface TraceItem {
  readonly id: string;
  readonly delivered: boolean;
  readonly sessions: readonly TraceSession[];
  readonly unit: UnitAnnotation | null;
}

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
  /** Sesión con contexto alto (11 § 1): en rojo. */
  readonly highContext: boolean;
  readonly label: string;
}

/** Barras de las sesiones de todas las issues con una escala común (las barras se comparan). */
export const bars = (
  items: readonly Pick<TraceItem, "id" | "sessions">[],
  days: readonly IsoDay[],
): Map<string, Bar[]> => {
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
        const context = s.highContext ? ", contexto por encima del 70 %" : "";
        return [
          {
            index: i,
            stack,
            height,
            highContext: s.highContext,
            label: `Sesión del ${formatWeekdayDay(s.day)}, ${formatEuros(s.costEur)}${context}`,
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

/** Día en Madrid de un instante ISO. */
export const madridDay = (instant: string): IsoDay => isoDay(madridDate(new Date(instant)));

export type MarkKind = "ready" | "review" | "ci" | "merge";

export interface Mark {
  readonly index: number;
  readonly kind: MarkKind;
  readonly label: string;
}

const MARK_LABEL: Record<MarkKind, string> = {
  ready: "PR lista",
  review: "revisión",
  ci: "CI en rojo",
  merge: "merge",
};

/** Hitos de la PR bajo la línea base (D90): PR lista y primera revisión (rayas) y merge (punto). */
export const marks = (milestones: Milestones | null, days: readonly IsoDay[]): Mark[] => {
  if (!milestones) return [];
  const index = new Map(days.map((d, i) => [d, i]));
  const entries: [MarkKind, string | null][] = [
    ["ready", milestones.readyAt],
    ["review", milestones.firstReviewAt],
    ["merge", milestones.mergedAt],
  ];
  return entries.flatMap(([kind, at]) => {
    if (!at) return [];
    const i = index.get(madridDay(at));
    return i === undefined ? [] : [{ index: i, kind, label: MARK_LABEL[kind] }];
  });
};

/**
 * Banda gris de lo normal de su tipo (11 § 3): empieza en la primera sesión y dura la mediana de la
 * duración del tipo; sin referencia, no hay banda (invariante 11).
 */
export const normalBand = (
  list: readonly Bar[],
  unit: UnitAnnotation | null,
  days: number,
): { from: number; to: number } | null => {
  const median = unit?.normal.durationDays.median ?? null;
  if (median === null || median <= 0 || list.length === 0) return null;
  const from = Math.min(...list.map((b) => b.index));
  return { from, to: Math.min(days - 1, from + Math.max(1, Math.round(median)) - 1) };
};
