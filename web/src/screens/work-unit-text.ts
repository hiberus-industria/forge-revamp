// Textos de la unidad de trabajo (11 § 4 y § 5): la API da cada regla con sus cifras (`{rule,
// facts}`) y lo normal ya calculado; aquí solo se rellenan las plantillas, sin decidir nada.
import type { components } from "../api/schema.gen.ts";
import { formatEuros, roundEuros } from "../locale.ts";

export type Note = components["schemas"]["Note"];
export type UnitPerson = components["schemas"]["UnitPerson"];

/** Espacio duro entre cifra y unidad («88 %», visual-direction § Reglas de detalle). */
const pct = (n: number): string => `${Math.round(n)} %`;

const decimal = new Intl.NumberFormat("es-ES", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
  useGrouping: "always",
});

/** «3,2 veces lo normal» (un decimal, 11 § 1). */
export const timesNormal = (times: number): string => `${decimal.format(times)} veces lo normal`;

const count = (n: number, one: string, many: string): string => (n === 1 ? one : `${n} ${many}`);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** «de 2 días» o «de 3 h» para una sola sesión (11 § 4, I2); nada si dura menos de media hora. */
const duration = (ms: number): string => {
  if (ms >= DAY) {
    const days = Math.round(ms / DAY);
    return days === 1 ? " de 1 día" : ` de ${days} días`;
  }
  const hours = Math.round(ms / HOUR);
  return hours >= 1 ? ` de ${hours} h` : "";
};

/** El hecho de una nota, con cifras (11 § 4). */
export const noteFact = (note: Note): string => {
  switch (note.rule) {
    case "high_context": {
      const f = note.facts;
      const who =
        f.sessions === 1 ? `Una sesión${duration(f.durationMs)}` : `${f.sessions} sesiones`;
      const weight = f.weightPct === null ? "" : ` Ahí se fue el ${pct(f.weightPct)} del coste.`;
      return `${who} por encima del 70 % de contexto, hasta el ${pct(f.peakPct)}.${weight}`;
    }
    case "many_compactions": {
      const f = note.facts;
      return `${f.compactions} compactaciones en ${count(f.sessions, "una sesión", "sesiones")}.`;
    }
    case "short_high_effort": {
      const f = note.facts;
      const level = f.effort === "max" ? "máximo" : "alto";
      return `Esfuerzo ${level} en ${count(f.turns, "un turno", "turnos")} de una a tres llamadas: ${formatEuros(f.costEur)}, el ${pct(f.weightPct)} de su coste esta semana.`;
    }
    case "low_cache": {
      const f = note.facts;
      return `${f.sessions === 1 ? "Una sesión" : `${f.sessions} sesiones`} con el ${pct(f.cacheRatePct)} de caché.`;
    }
  }
};

const ADVICE: Record<Note["rule"], string> = {
  high_context: "Una sesión nueva con un resumen sale más barata.",
  many_compactions: "Partir el trabajo en sesiones más cortas evita resumir tantas veces.",
  short_high_effort: "Para preguntas cortas, con el esfuerzo medio basta.",
  low_cache: "Cambiar de modelo o de instrucciones a mitad de sesión rompe la caché.",
};

/** La nota completa (Tu trabajo, ficha): hecho + consejo fijo de su regla. */
export const noteText = (note: Note): string => `${noteFact(note)} ${ADVICE[note.rule]}`;

/** Suma de importes redondeados (como se ven), en euros. */
export const sumEuros = (amounts: readonly string[]): number =>
  amounts.reduce((total, a) => total + roundEuros(a), 0);

/** La persona de una issue en «Todo el equipo» (D92): nombre para managers; si no, «Tú» u «Otra persona». */
export const personLabel = (persons: readonly UnitPerson[]): string => {
  const labels = persons.map((p) => (p.me ? "Tú" : (p.name ?? "Otra persona")));
  const others = labels.filter((l) => l === "Otra persona").length;
  const named = [...new Set(labels.filter((l) => l !== "Otra persona"))];
  if (others > 1) named.push(`otras ${others} personas`);
  else if (others === 1) named.push(named.length === 0 ? "Otra persona" : "otra persona");
  return named.length <= 1
    ? (named[0] ?? "")
    : `${named.slice(0, -1).join(", ")} y ${named.at(-1)}`;
};

/** «31,40 €» y, si costó más del doble de lo normal (R5), «3,2 veces lo normal» en rojo. */
export const costTimes = (unit: { timesNormal: number | null; expensive: boolean } | null) =>
  unit?.expensive && unit.timesNormal !== null ? timesNormal(unit.timesNormal) : null;
