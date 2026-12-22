import {
  addDecimal,
  DECIMAL_ZERO,
  type Decimal,
  isPositive,
  plainDecimal,
} from "../../../shared/kernel/index.ts";

/**
 * Umbrales de las reglas de lectura (11 § 9), configuración de reporting revisable tras el primer
 * mes. El 70 % y las 3 llamadas de la sesión con contexto alto también están en `mv_session_stats`
 * (cambiarlos exige una migración).
 */
export interface ReadingThresholds {
  /** Llamada con contexto alto (R1): fracción del límite efectivo. */
  readonly highContextRatio: number;
  /** R2: compactaciones de la issue en la semana; H4: en total en la issue. */
  readonly manyCompactions: number;
  /** R3: turno corto, en llamadas. */
  readonly shortTurnCalls: number;
  /** R3: parte del coste de la issue en la semana (estrictamente mayor). */
  readonly shortTurnsShare: number;
  /** R4: tasa de caché baja (estrictamente menor) en sesiones de al menos `lowCacheMinCalls`. */
  readonly lowCacheRate: number;
  readonly lowCacheMinCalls: number;
  /** R5 y medidas fuera de lo normal: veces la mediana (estrictamente mayor). */
  readonly outlierFactor: number;
  /** Peso en el coste que se menciona en la nota. */
  readonly mentionShare: number;
  /** Muestra mínima de lo normal (invariante 11). */
  readonly minSample: number;
  /** Ventana de lo normal en meses móviles (D183). */
  readonly normalWindowMonths: number;
  /** Proyectos: IA por hora sobre la media del área, en rojo (estrictamente mayor, 11 § 6). */
  readonly projectRateOver: number;
  /** Proyectos, P1: cambio de la IA por hora frente al periodo anterior. */
  readonly projectVariation: number;
  /** Proyectos, P2: parte del gasto en una sola tarea. */
  readonly projectConcentration: number;
  /** Equipo: efecto mínimo de un hallazgo, en los dos sentidos (D204). */
  readonly teamFindingEffect: number;
  /** Equipo: subida frente al periodo anterior, en rojo. */
  readonly teamRise: number;
  /** Equipo: parte de PRs con CI en rojo o de issues reabiertas, en rojo. */
  readonly teamFailureShare: number;
  /** Por persona: coste mediano sobre el del equipo, en rojo (estrictamente mayor). */
  readonly personCostOver: number;
  /** Por persona: sesiones con contexto alto en el periodo, en rojo. */
  readonly personHighContextSessions: number;
}

export const DEFAULT_THRESHOLDS: ReadingThresholds = {
  highContextRatio: 0.7,
  manyCompactions: 3,
  shortTurnCalls: 3,
  shortTurnsShare: 0.3,
  lowCacheRate: 0.5,
  lowCacheMinCalls: 10,
  outlierFactor: 2,
  mentionShare: 0.3,
  minSample: 10,
  normalWindowMonths: 6,
  projectRateOver: 0.3,
  projectVariation: 0.25,
  projectConcentration: 0.5,
  teamFindingEffect: 0.1,
  teamRise: 0.25,
  teamFailureShare: 0.1,
  personCostOver: 0.25,
  personHighContextSessions: 5,
};

// ── Lo normal (11 § 1 y § 3) ──────────────────────────────────────────────────────────────────

/** Mediana; nula sin valores. Con un número par, la media de los dos centrales. */
export const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};

/** Lo normal de una medida: mediana con su muestra; sin muestra suficiente, `median` nula. */
export interface Normal {
  readonly median: number | null;
  readonly sample: number;
}

export const normalOf = (values: readonly number[], minSample: number): Normal => ({
  median: values.length >= minSample ? median(values) : null,
  sample: values.length,
});

/** Una medida de la issue frente a lo normal de su tipo. */
export interface Measured {
  readonly value: number | null;
  readonly normal: Normal;
  /** `value / mediana` (11 § 1, «veces lo normal»); nula sin valor, sin referencia o con mediana 0. */
  readonly times: number | null;
  /** Fuera de lo normal (en rojo): > factor × mediana o, en la caché, < mediana / factor. */
  readonly red: boolean;
}

export type Direction = "above" | "below" | "none";

export const measure = (
  value: number | null,
  normal: Normal,
  direction: Direction,
  factor: number,
): Measured => {
  const m = normal.median;
  const times = value === null || m === null || m === 0 ? null : value / m;
  const red =
    times !== null &&
    ((direction === "above" && times > factor) || (direction === "below" && times < 1 / factor));
  return { value, normal, times, red };
};

// ── Issue entregada y días (D99, D179, D182) ──────────────────────────────────────────────────

export interface DeliveryFacts {
  readonly state: string;
  readonly stateReason: string | null;
  readonly closedAt: Date | null;
}

/** Entregada (D99, D179): cerrada como `completed` desde el lanzamiento (sin él, sin corte). */
export const isDelivered = (issue: DeliveryFacts, launch: Date | null): boolean =>
  issue.state === "closed" &&
  issue.stateReason === "completed" &&
  issue.closedAt !== null &&
  (launch === null || issue.closedAt >= launch);

const HOUR_MS = 3_600_000;

/** Días naturales entre dos instantes (D182): horas ÷ 24, sin redondear. */
export const daysBetween = (from: Date, to: Date): number =>
  (to.getTime() - from.getTime()) / HOUR_MS / 24;

export const hoursBetween = (from: Date, to: Date): number =>
  (to.getTime() - from.getTime()) / HOUR_MS;

// ── Notas de la semana (11 § 4) ───────────────────────────────────────────────────────────────

/** Una sesión de la issue en la semana: la sesión entera y lo que la issue pone en ella (D185). */
export interface WeekSession {
  readonly rootSessionId: string;
  readonly highContext: boolean;
  readonly peakContextPct: number | null;
  readonly durationMs: number;
  readonly calls: number;
  readonly cacheRate: number | null;
  /** Coste de las llamadas de la issue en la semana dentro de esta sesión. */
  readonly issueCostEur: Decimal;
  /** Compactaciones de la issue en la semana dentro de esta sesión. */
  readonly compactions: number;
}

/** Un turno de la semana con llamadas de la issue. */
export interface WeekTurn {
  readonly calls: number;
  readonly effort: string | null;
  readonly issueCostEur: Decimal;
}

export interface WeekIssueFacts {
  /** Coste de la issue en la semana (de quien se evalúa). */
  readonly costEur: Decimal;
  readonly sessions: readonly WeekSession[];
  readonly turns: readonly WeekTurn[];
}

export type NoteRule = "high_context" | "many_compactions" | "short_high_effort" | "low_cache";

/** Orden de 11 § 4: ante un empate en el peso, va primero la que aparece antes. */
const RULE_ORDER: readonly NoteRule[] = [
  "high_context",
  "many_compactions",
  "short_high_effort",
  "low_cache",
];

/** Nota de la semana: regla y cifras (`{rule, facts}`); la SPA rellena la plantilla (11 § 10). */
export type Note =
  | {
      readonly rule: "high_context";
      readonly facts: {
        readonly sessions: number;
        /** Duración de la sesión más larga, en ms (la plantilla la dice en días u horas). */
        readonly durationMs: number;
        readonly peakPct: number;
        /** % entero del coste; nulo si no llega al peso que se menciona. */
        readonly weightPct: number | null;
      };
    }
  | {
      readonly rule: "many_compactions";
      readonly facts: { readonly compactions: number; readonly sessions: number };
    }
  | {
      readonly rule: "short_high_effort";
      readonly facts: {
        readonly effort: "high" | "max";
        readonly turns: number;
        readonly costEur: Decimal;
        readonly weightPct: number;
      };
    }
  | {
      readonly rule: "low_cache";
      readonly facts: {
        readonly sessions: number;
        /** Tasa de caché (% entero) de la peor sesión. */
        readonly cacheRatePct: number;
      };
    };

interface Candidate {
  readonly note: Note;
  /** Peso exacto en el coste, para elegir la nota de la issue. */
  readonly weight: number;
}

const sum = (values: readonly Decimal[]): Decimal => values.reduce(addDecimal, DECIMAL_ZERO);

const toNumber = (d: Decimal): number => Number(plainDecimal(d));

const share = (part: Decimal, total: Decimal): number => {
  const t = toNumber(total);
  return t > 0 ? toNumber(part) / t : 0;
};

const pct = (ratio: number): number => Math.round(ratio * 100);

/**
 * Las cuatro reglas que van al margen (R1–R4) sobre la semana de una issue; R5 no es nota: es el
 * «X veces lo normal» en rojo. Sin coste en la semana (denominador 0) no se evalúa ninguna.
 */
export const weekNotes = (facts: WeekIssueFacts, t: ReadingThresholds): Note[] =>
  candidates(facts, t).map((c) => c.note);

const candidates = (facts: WeekIssueFacts, t: ReadingThresholds): Candidate[] => {
  if (!isPositive(facts.costEur)) return [];
  const out: Candidate[] = [];

  const high = facts.sessions.filter((s) => s.highContext);
  if (high.length > 0) {
    const weight = share(sum(high.map((s) => s.issueCostEur)), facts.costEur);
    out.push({
      weight,
      note: {
        rule: "high_context",
        facts: {
          sessions: high.length,
          durationMs: Math.max(...high.map((s) => s.durationMs)),
          peakPct: pct(Math.max(...high.map((s) => (s.peakContextPct ?? 0) / 100))),
          weightPct: weight >= t.mentionShare ? pct(weight) : null,
        },
      },
    });
  }

  const compacted = facts.sessions.filter((s) => s.compactions > 0);
  const compactions = compacted.reduce((n, s) => n + s.compactions, 0);
  if (compactions >= t.manyCompactions) {
    out.push({
      weight: share(sum(compacted.map((s) => s.issueCostEur)), facts.costEur),
      note: { rule: "many_compactions", facts: { compactions, sessions: compacted.length } },
    });
  }

  const short = facts.turns.filter(
    (turn) => turn.calls <= t.shortTurnCalls && (turn.effort === "high" || turn.effort === "max"),
  );
  const shortCost = sum(short.map((turn) => turn.issueCostEur));
  const shortWeight = share(shortCost, facts.costEur);
  if (shortWeight > t.shortTurnsShare) {
    out.push({
      weight: shortWeight,
      note: {
        rule: "short_high_effort",
        facts: {
          effort: short.some((turn) => turn.effort === "max") ? "max" : "high",
          turns: short.length,
          costEur: shortCost,
          weightPct: pct(shortWeight),
        },
      },
    });
  }

  const lowCache = facts.sessions.filter(
    (s) => s.calls >= t.lowCacheMinCalls && s.cacheRate !== null && s.cacheRate < t.lowCacheRate,
  );
  if (lowCache.length > 0) {
    out.push({
      weight: share(sum(lowCache.map((s) => s.issueCostEur)), facts.costEur),
      note: {
        rule: "low_cache",
        facts: {
          sessions: lowCache.length,
          cacheRatePct: pct(Math.min(...lowCache.map((s) => s.cacheRate ?? 0))),
        },
      },
    });
  }
  return out;
};

/** La nota de la issue (11 § 4): la de mayor peso en el coste; si empatan, la primera de la tabla. */
export const issueNote = (facts: WeekIssueFacts, t: ReadingThresholds): Note | null => {
  const all = candidates(facts, t);
  all.sort(
    (a, b) =>
      b.weight - a.weight || RULE_ORDER.indexOf(a.note.rule) - RULE_ORDER.indexOf(b.note.rule),
  );
  return all[0]?.note ?? null;
};
