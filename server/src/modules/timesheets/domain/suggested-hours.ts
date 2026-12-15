/**
 * Horas sugeridas de un día (05 § Horas sugeridas, D34, D72, F038). Funciones puras.
 *
 * - **Ventanas** por persona, sin mirar la tarea: usos con huecos ≤ 30 min. Duración = último uso −
 *   primer uso + 15 min (un uso aislado, 15 min).
 * - Una ventana que **cruza la medianoche** de Madrid se corta: cada día cuenta su trozo. La cola de
 *   15 min del último uso cuenta en el día de ese uso, aunque pase de las 24:00.
 * - El trozo de cada ventana se reparte entre las líneas en proporción a sus usos en ese trozo.
 * - El **total del día** se redondea al cuarto de hora más cercano (mínimo uno si hay usos) y se
 *   reparte en cuartos por el **método del mayor resto**: alternar entre tareas no suma más que el
 *   tiempo real. Una línea con usos tiene al menos un cuarto, aunque eso pase del total.
 */

export const GAP_MS = 30 * 60_000;
export const TAIL_MS = 15 * 60_000;
export const QUARTER_MINUTES = 15;

/** Un uso: su instante y la línea a la que va (`null` si es de otro día: solo marca ventanas). */
export interface TimedUse {
  readonly at: Date;
  readonly line: string | null;
}

/** Trozo de una ventana que cuenta para una línea: de dónde a dónde y cuántos minutos le tocan. */
export interface WindowShare {
  readonly from: string;
  readonly to: string;
  readonly uses: number;
  /** Minutos sin redondear que le tocan a la línea en esa ventana. */
  readonly minutes: number;
}

export interface SuggestedDay {
  /** Minutos sugeridos de cada línea, en múltiplos de 15. */
  readonly minutes: ReadonlyMap<string, number>;
  /** Tiempo real de actividad del día, en minutos (sin redondear). */
  readonly activeMinutes: number;
  readonly windows: ReadonlyMap<string, readonly WindowShare[]>;
}

/**
 * `uses`: los del día con su línea y, con `line: null`, los de la media hora antes y después (para
 * saber si una ventana viene del día anterior o sigue en el siguiente). `start`/`end`: el día.
 */
export const suggestDay = (uses: readonly TimedUse[], start: Date, end: Date): SuggestedDay => {
  const sorted = [...uses].sort((a, b) => a.at.getTime() - b.at.getTime());
  const windows: TimedUse[][] = [];
  for (const use of sorted) {
    const current = windows.at(-1);
    const last = current?.at(-1);
    if (current && last && use.at.getTime() - last.at.getTime() <= GAP_MS) current.push(use);
    else windows.push([use]);
  }

  const raw = new Map<string, number>();
  const shares = new Map<string, WindowShare[]>();
  let activeMs = 0;
  for (const window of windows) {
    const inDay = window.filter((u) => u.line !== null && u.at >= start && u.at < end);
    const first = window[0];
    const last = window.at(-1);
    if (inDay.length === 0 || !first || !last) continue;
    const from = Math.max(first.at.getTime(), start.getTime());
    const to = last.at >= end ? end.getTime() : last.at.getTime() + TAIL_MS;
    const ms = to - from;
    activeMs += ms;
    const counts = new Map<string, number>();
    for (const u of inDay) counts.set(u.line as string, (counts.get(u.line as string) ?? 0) + 1);
    for (const [line, n] of counts) {
      const minutes = ((ms / 60_000) * n) / inDay.length;
      raw.set(line, (raw.get(line) ?? 0) + minutes);
      const list = shares.get(line) ?? [];
      list.push({
        from: new Date(from).toISOString(),
        to: new Date(to).toISOString(),
        uses: n,
        minutes,
      });
      shares.set(line, list);
    }
  }

  const activeMinutes = activeMs / 60_000;
  return { minutes: roundQuarters(raw, activeMinutes), activeMinutes, windows: shares };
};

/**
 * Reparte el total redondeado en cuartos de hora por el mayor resto (empates: por clave, para que
 * sea determinista) y da un cuarto a cada línea que se quedó sin ninguno.
 */
export const roundQuarters = (
  raw: ReadonlyMap<string, number>,
  totalMinutes: number,
): Map<string, number> => {
  const out = new Map<string, number>();
  if (raw.size === 0) return out;
  const quarters = Math.max(1, Math.round(totalMinutes / QUARTER_MINUTES));
  const exact = [...raw].map(([line, m]) => ({ line, q: m / QUARTER_MINUTES }));
  let given = 0;
  for (const e of exact) {
    const floor = Math.floor(e.q + 1e-9);
    out.set(e.line, floor);
    given += floor;
  }
  const byRemainder = [...exact].sort(
    (a, b) =>
      b.q - Math.floor(b.q + 1e-9) - (a.q - Math.floor(a.q + 1e-9)) || a.line.localeCompare(b.line),
  );
  for (let i = 0; given < quarters && i < byRemainder.length; i++, given++) {
    const line = (byRemainder[i] as { line: string }).line;
    out.set(line, (out.get(line) ?? 0) + 1);
  }
  for (const [line, q] of out) out.set(line, Math.max(1, q) * QUARTER_MINUTES);
  return out;
};
