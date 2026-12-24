// Equipo (D91, D106; 11 § 5.1–5.4): lo que el equipo aprende de las issues entregadas en el periodo.
// Hallazgos, lo normal de cada tipo, las cinco vistas y, para managers, la tabla por persona. Puro:
// recibe las issues y sus usos ya leídos. La muestra es la del periodo filtrado, no la de § 1.
import { type Decimal, type Period, periodOf, plainDecimal } from "../../../shared/kernel/index.ts";
import { monthsOf, type PeriodRange } from "./projects.ts";
import { isDelivered, type Normal, normalOf, type ReadingThresholds } from "./reading-rules.ts";
import { measuresOf, typeKey, type WorkUnit } from "./work-units.ts";

/** Coste de una issue por persona, herramienta, modelo y esfuerzo. */
export interface TeamUse {
  readonly workItemId: string;
  readonly personId: string;
  readonly toolKind: string;
  readonly modelId: string | null;
  readonly modelName: string | null;
  readonly effort: string | null;
  readonly costEur: Decimal;
  readonly calls: number;
}

/** Una sesión con llamadas de una issue (la misma sesión puede estar en varias, D185). */
export interface TeamSession {
  readonly workItemId: string;
  readonly rootSessionId: string;
  readonly personId: string;
  readonly highContext: boolean;
}

/** Una PR de una issue (la misma PR puede cerrar varias). */
export interface TeamChangeRequest {
  readonly workItemId: string;
  readonly changeRequestId: string;
  readonly ciRed: boolean;
  readonly closedUnmerged: boolean;
}

export interface TeamFilters {
  readonly clientId: string | null;
  /** Issues cuya herramienta de más coste es esta (D202). */
  readonly toolKind: string | null;
  /** Issues cuya persona de más coste es esta (D203); solo managers (D92). */
  readonly personId: string | null;
}

/** Una parte sobre el total, de 0 a 1; nula sin muestra suficiente. La muestra, en issues. */
export interface Share {
  readonly share: number | null;
  readonly sample: number;
  /** Por encima de su umbral fijo (11 § 9): en rojo. */
  readonly red: boolean;
}

/** Mediana del periodo y su cambio frente al anterior. */
export interface Trended extends Normal {
  /** 0,26 = sube un 26 %; nulo sin referencia en los dos periodos (D201). */
  readonly change: number | null;
  /** Subida ≥ 25 %: en rojo. */
  readonly rise: boolean;
}

export interface ModelEffortShare {
  readonly modelId: string | null;
  readonly modelName: string | null;
  readonly effort: string | null;
  readonly share: number;
}

export interface TeamType {
  /** Nulo = «Sin tipo» (D93). */
  readonly type: string | null;
  readonly delivered: number;
  /** Al menos 10 entregadas; sin ella, todas las cifras son nulas (invariante 11). */
  readonly reference: boolean;
  /** Vista 1. */
  readonly costEur: Trended;
  readonly durationDays: Trended;
  /** Vista 2. */
  readonly reviewRounds: Normal;
  readonly ciRed: Share;
  readonly closedUnmerged: Share;
  readonly reopened: Share;
  /** Vista 3. */
  readonly peakContextPct: Normal;
  readonly highContextSessions: number | null;
  readonly compactions: Normal;
  readonly userTurns: Normal;
  readonly subagentShare: Normal;
  readonly cacheRate: Normal;
  /** Vista 4: reparto del coste, de más a menos; vacío sin referencia. */
  readonly mix: readonly ModelEffortShare[];
  /** La entregada más cerca de la mediana de coste (11 § 5.3). */
  readonly typicalId: string | null;
}

/** Vista 5 (D202, D206). */
export interface TeamTool {
  readonly toolKind: string;
  /** Issues en las que es la herramienta de más coste. */
  readonly issues: number;
  /** Mediana de su parte en las issues donde se usó. */
  readonly costEur: Normal;
  readonly reviewRounds: Normal;
  readonly ciRed: Share;
  readonly reopened: Share;
}

/** Catálogo fijo (11 § 5.2), en su orden: decide los empates. */
export const FINDING_RULES = ["full_context", "effort", "trend", "compactions"] as const;
export type FindingRule = (typeof FINDING_RULES)[number];

export interface FindingGroup {
  readonly issues: number;
  readonly medianCostEur: number;
  /** Nulas si a alguno de los dos grupos le falta muestra en esa medida (D99). */
  readonly reviewRounds: number | null;
  readonly durationDays: number | null;
  readonly typicalId: string;
}

export interface Finding {
  readonly rule: FindingRule;
  readonly type: string | null;
  /** Coste mediano del grupo ÷ el de su comparación. */
  readonly ratio: number;
  /** El que tiene lo que se mira: contexto lleno, esfuerzo alto, periodo actual, compactaciones. */
  readonly group: FindingGroup;
  readonly rest: FindingGroup;
  /** Solo en H3: coste mediano de cada mes de los dos periodos, en orden. */
  readonly months: readonly { readonly period: Period; readonly costEur: Normal }[];
}

export interface TeamPerson {
  readonly personId: string;
  readonly delivered: number;
  readonly reference: boolean;
  readonly medianCostEur: number | null;
  readonly durationDays: Normal;
  readonly reviewRounds: Normal;
  readonly highContextSessions: number | null;
  readonly maxEffortShare: number | null;
  /** Coste mediano > 1,25× el del equipo. */
  readonly highCost: boolean;
  /** 5 o más sesiones con contexto alto. */
  readonly manyHighContext: boolean;
}

export interface TeamSummary {
  readonly delivered: number;
  /** De más a menos entregadas; «Sin tipo», al final. */
  readonly types: readonly TeamType[];
  readonly tools: readonly TeamTool[];
  /** De más a menos efecto, uno por hallazgo (D205): titular y dos hojas. */
  readonly findings: readonly Finding[];
  readonly persons: readonly TeamPerson[];
}

export interface TeamFacets {
  readonly clientIds: readonly string[];
  readonly toolKinds: readonly string[];
  readonly personIds: readonly string[];
}

/** Titular y dos hojas. */
const MAX_FINDINGS = 3;

const toNumber = (d: Decimal): number => Number(plainDecimal(d));
/** Millonésimas enteras: las distancias a la mediana se comparan sin el ruido de la coma flotante. */
const micros = (d: Decimal): number => Math.round(toNumber(d) * 1e6);

/** Cociente de dos importes sobre millonésimas enteras: 3,30 ÷ 3,00 da 1,1 exacto, no 1,0999…. */
const costRatio = (a: number, b: number): number => Math.round(a * 1e6) / Math.round(b * 1e6);

const groupBy = <T>(rows: readonly T[], key: (r: T) => string): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const list = out.get(key(r));
    if (list) list.push(r);
    else out.set(key(r), [r]);
  }
  return out;
};

/** La clave de más coste; si empatan, la de más llamadas y después por orden alfabético. */
const dominant = (uses: readonly TeamUse[], key: (u: TeamUse) => string): string | null => {
  const totals = [...groupBy(uses, key)].map(([k, list]) => ({
    key: k,
    cost: list.reduce((n, u) => n + micros(u.costEur), 0),
    calls: list.reduce((n, u) => n + u.calls, 0),
  }));
  totals.sort((a, b) => b.cost - a.cost || b.calls - a.calls || (a.key < b.key ? -1 : 1));
  return totals[0]?.key ?? null;
};

/** Una issue con lo que Equipo mira de ella. */
interface TeamUnit {
  readonly unit: WorkUnit;
  readonly closedAt: Date;
  readonly uses: readonly TeamUse[];
  readonly toolKind: string | null;
  readonly personId: string | null;
}

export interface TeamInput {
  readonly units: readonly WorkUnit[];
  readonly uses: readonly TeamUse[];
  readonly sessions: readonly TeamSession[];
  readonly changeRequests: readonly TeamChangeRequest[];
  readonly launch: Date | null;
  readonly now: Date;
  readonly thresholds: ReadingThresholds;
}

/** Entregadas (D99, D179) en unos meses de Madrid, por la fecha de su cierre. */
export const deliveredIn = (
  units: readonly WorkUnit[],
  range: PeriodRange,
  launch: Date | null,
): WorkUnit[] =>
  units.filter((u) => {
    if (!isDelivered(u, launch) || u.closedAt === null) return false;
    const period = periodOf(u.closedAt);
    return period >= range.from && period <= range.to;
  });

const teamUnits = (input: TeamInput, range: PeriodRange): TeamUnit[] => {
  const uses = groupBy(input.uses, (u) => u.workItemId);
  return deliveredIn(input.units, range, input.launch).map((unit) => {
    const own = uses.get(unit.workItemId) ?? [];
    return {
      unit,
      closedAt: unit.closedAt as Date,
      uses: own,
      toolKind: dominant(own, (u) => u.toolKind),
      personId: dominant(own, (u) => u.personId),
    };
  });
};

const matches =
  (f: TeamFilters) =>
  (u: TeamUnit): boolean =>
    (f.clientId === null || u.unit.clientId === f.clientId) &&
    (f.toolKind === null || u.toolKind === f.toolKind) &&
    (f.personId === null || u.personId === f.personId);

const costOf = (u: TeamUnit): number => toNumber(u.unit.costEur);

const present = (values: readonly (number | null)[]): number[] =>
  values.filter((v): v is number => v !== null);

/** La entregada cuyo coste está más cerca de la mediana; si empatan, la más reciente (11 § 5.3). */
export const typicalOf = (units: readonly WorkUnit[]): string | null => {
  const center = normalOf(
    units.map((u) => micros(u.costEur)),
    1,
  ).median;
  if (center === null) return null;
  const [first] = [...units].sort(
    (a, b) =>
      Math.abs(micros(a.costEur) - center) - Math.abs(micros(b.costEur) - center) ||
      (b.closedAt?.getTime() ?? 0) - (a.closedAt?.getTime() ?? 0) ||
      (a.workItemId < b.workItemId ? -1 : 1),
  );
  return first?.workItemId ?? null;
};

const NO_NORMAL = (sample: number): Normal => ({ median: null, sample });

/** Lo que necesita cada resumen de un grupo de issues, con los umbrales ya puestos. */
const reader = (input: TeamInput) => {
  const t = input.thresholds;
  const sessions = groupBy(input.sessions, (s) => s.workItemId);
  const changeRequests = groupBy(input.changeRequests, (c) => c.workItemId);
  const measured = (u: TeamUnit) => measuresOf(u.unit, input.now);

  const normal = (values: readonly (number | null)[]): Normal =>
    normalOf(present(values), t.minSample);
  const rounds = (units: readonly TeamUnit[]) => normal(units.map((u) => measured(u).reviewRounds));
  const days = (units: readonly TeamUnit[]) => normal(units.map((u) => measured(u).durationDays));
  const cost = (units: readonly TeamUnit[]) => normal(units.map(costOf));

  /** Parte de las PRs de las issues con una PR mergeada (D99); cada PR, una vez. */
  const ofChangeRequests = (
    units: readonly TeamUnit[],
    is: (c: TeamChangeRequest) => boolean,
    redFrom: number | null,
  ): Share => {
    const merged = units.filter((u) => measured(u).reviewRounds !== null);
    const prs = new Map(
      merged
        .flatMap((u) => changeRequests.get(u.unit.workItemId) ?? [])
        .map((c) => [c.changeRequestId, c]),
    );
    if (merged.length < t.minSample || prs.size === 0) {
      return { share: null, sample: merged.length, red: false };
    }
    const share = [...prs.values()].filter(is).length / prs.size;
    return { share, sample: merged.length, red: redFrom !== null && share >= redFrom };
  };

  const reopened = (units: readonly TeamUnit[]): Share => {
    if (units.length < t.minSample) return { share: null, sample: units.length, red: false };
    const share = units.filter((u) => u.unit.reopenings > 0).length / units.length;
    return { share, sample: units.length, red: share >= t.teamFailureShare };
  };

  /** Sesiones con contexto alto de unas issues, cada una una vez; de una persona, si se da. */
  const highContextSessions = (units: readonly TeamUnit[], personId: string | null): number =>
    new Set(
      units
        .flatMap((u) => sessions.get(u.unit.workItemId) ?? [])
        .filter((s) => s.highContext && (personId === null || s.personId === personId))
        .map((s) => s.rootSessionId),
    ).size;

  return {
    t,
    measured,
    normal,
    rounds,
    days,
    cost,
    ciRed: (units: readonly TeamUnit[]) =>
      ofChangeRequests(units, (c) => c.ciRed, t.teamFailureShare),
    closedUnmerged: (units: readonly TeamUnit[]) =>
      ofChangeRequests(units, (c) => c.closedUnmerged, null),
    reopened,
    highContextSessions,
  };
};
type Reader = ReturnType<typeof reader>;

/** Los umbrales se comparan con el cociente, sin restar 1: en coma flotante fallaría en el límite. */
const trended = (
  current: Normal,
  previous: Normal | null,
  t: ReadingThresholds,
  divide: (a: number, b: number) => number = (a, b) => a / b,
): Trended => {
  const before = previous?.median ?? null;
  const ratio = current.median === null || !before ? null : divide(current.median, before);
  return {
    ...current,
    change: ratio === null ? null : ratio - 1,
    rise: ratio !== null && ratio >= 1 + t.teamRise,
  };
};

const mixOf = (units: readonly TeamUnit[]): ModelEffortShare[] => {
  const uses = units.flatMap((u) => u.uses);
  const total = uses.reduce((n, u) => n + micros(u.costEur), 0);
  if (total <= 0) return [];
  return [...groupBy(uses, (u) => `${u.modelId ?? ""}|${u.effort ?? ""}`)]
    .map(([, list]): ModelEffortShare => {
      const [first] = list as [TeamUse, ...TeamUse[]];
      return {
        modelId: first.modelId,
        modelName: first.modelName,
        effort: first.effort,
        share: list.reduce((n, u) => n + micros(u.costEur), 0) / total,
      };
    })
    .filter((m) => m.share > 0)
    .sort((a, b) => b.share - a.share);
};

const typeSummary = (
  r: Reader,
  type: string | null,
  units: readonly TeamUnit[],
  previous: readonly TeamUnit[] | null,
): TeamType => {
  const n = units.length;
  const reference = n >= r.t.minSample;
  return {
    type,
    delivered: n,
    reference,
    costEur: trended(r.cost(units), previous && r.cost(previous), r.t, costRatio),
    durationDays: trended(r.days(units), previous && r.days(previous), r.t),
    reviewRounds: r.rounds(units),
    ciRed: r.ciRed(units),
    closedUnmerged: r.closedUnmerged(units),
    reopened: r.reopened(units),
    peakContextPct: r.normal(units.map((u) => u.unit.peakContextPct)),
    highContextSessions: reference ? r.highContextSessions(units, null) : null,
    compactions: r.normal(units.map((u) => u.unit.compactions)),
    userTurns: r.normal(units.map((u) => r.measured(u).userTurns)),
    subagentShare: r.normal(units.map((u) => r.measured(u).subagentShare)),
    cacheRate: r.normal(units.map((u) => u.unit.cacheRate)),
    mix: reference ? mixOf(units) : [],
    typicalId: reference ? typicalOf(units.map((u) => u.unit)) : null,
  };
};

const toolSummary = (r: Reader, toolKind: string, units: readonly TeamUnit[]): TeamTool => {
  const own = units.filter((u) => u.toolKind === toolKind);
  const parts = units.flatMap((u) => {
    const uses = u.uses.filter((x) => x.toolKind === toolKind);
    return uses.length === 0 ? [] : [uses.reduce((n, x) => n + micros(x.costEur), 0) / 1e6];
  });
  return {
    toolKind,
    issues: own.length,
    costEur: r.normal(parts),
    reviewRounds: r.rounds(own),
    ciRed: r.ciRed(own),
    reopened: r.reopened(own),
  };
};

// ── Hallazgos (11 § 5.2) ──────────────────────────────────────────────────────────────────────

const HIGH_EFFORT: ReadonlySet<string> = new Set(["high", "max"]);

/** Compara dos grupos del mismo tipo; nulo si a alguno le falta muestra o el efecto es pequeño. */
const compare = (
  r: Reader,
  rule: FindingRule,
  type: string | null,
  group: readonly TeamUnit[],
  rest: readonly TeamUnit[],
  months: Finding["months"] = [],
): Finding | null => {
  const [a, b] = [r.cost(group).median, r.cost(rest).median];
  if (a === null || !b) return null;
  const ratio = costRatio(a, b);
  const by = r.t.teamFindingEffect;
  if (ratio < 1 + by && ratio > 1 - by) return null;
  const rounds = [r.rounds(group).median, r.rounds(rest).median] as const;
  const days = [r.days(group).median, r.days(rest).median] as const;
  const paired = (pair: readonly [number | null, number | null], i: 0 | 1): number | null =>
    pair[0] === null || pair[1] === null ? null : pair[i];
  const side = (units: readonly TeamUnit[], median: number, i: 0 | 1): FindingGroup => ({
    issues: units.length,
    medianCostEur: median,
    reviewRounds: paired(rounds, i),
    durationDays: paired(days, i),
    typicalId: typicalOf(units.map((u) => u.unit)) as string,
  });
  return { rule, type, ratio, group: side(group, a, 0), rest: side(rest, b, 1), months };
};

const split = (
  units: readonly TeamUnit[],
  of: (u: WorkUnit) => boolean | null,
): [TeamUnit[], TeamUnit[]] => [
  units.filter((u) => of(u.unit) === true),
  units.filter((u) => of(u.unit) === false),
];

const effectOf = (f: Finding): number => Math.abs(f.ratio - 1);
const byEffect = (a: Finding, b: Finding): number =>
  effectOf(b) - effectOf(a) || FINDING_RULES.indexOf(a.rule) - FINDING_RULES.indexOf(b.rule);

const findingsOf = (
  r: Reader,
  byType: ReadonlyMap<string, readonly TeamUnit[]>,
  previousByType: ReadonlyMap<string, readonly TeamUnit[]> | null,
  months: readonly Period[],
): Finding[] => {
  const candidates = [...byType.values()].flatMap((units): Finding[] => {
    const type = units[0]?.unit.type ?? null;
    const full = split(units, (u) =>
      u.peakContextPct === null ? null : u.highContextSessions > 0,
    );
    const effort = split(units, (u) =>
      u.effortDominant === null ? null : HIGH_EFFORT.has(u.effortDominant),
    );
    const compacted = split(units, (u) => u.compactions >= r.t.manyCompactions);
    const before = previousByType?.get(typeKey(type)) ?? [];
    const monthly = groupBy([...before, ...units], (u) => periodOf(u.closedAt));
    return [
      compare(r, "full_context", type, ...full),
      compare(r, "effort", type, ...effort),
      compare(
        r,
        "trend",
        type,
        units,
        before,
        months.map((period) => ({ period, costEur: r.cost(monthly.get(period) ?? []) })),
      ),
      compare(r, "compactions", type, ...compacted),
    ].filter((f) => f !== null);
  });
  // El tipo con más efecto de cada hallazgo (D205); después, entre ellos.
  return FINDING_RULES.flatMap((rule) => {
    const [best] = candidates.filter((f) => f.rule === rule).sort(byEffect);
    return best ? [best] : [];
  })
    .sort(byEffect)
    .slice(0, MAX_FINDINGS);
};

// ── Por persona (11 § 5.4, solo managers) ─────────────────────────────────────────────────────

/** Las de alguna entregada y, con 0, las demás que han usado IA en el periodo (D191). */
const personRows = (
  r: Reader,
  units: readonly TeamUnit[],
  activePersonIds: readonly string[],
): TeamPerson[] => {
  const team = r.cost(units).median;
  const byPerson = groupBy(units, (u) => u.personId ?? "");
  for (const id of activePersonIds) if (!byPerson.has(id)) byPerson.set(id, []);
  return [...byPerson]
    .filter(([personId]) => personId !== "")
    .map(([personId, own]): TeamPerson => {
      const delivered = own.length;
      if (delivered < r.t.minSample) {
        return {
          personId,
          delivered,
          reference: false,
          medianCostEur: null,
          durationDays: NO_NORMAL(delivered),
          reviewRounds: NO_NORMAL(delivered),
          highContextSessions: null,
          maxEffortShare: null,
          highCost: false,
          manyHighContext: false,
        };
      }
      const cost = r.cost(own).median;
      const uses = own.flatMap((u) => u.uses).filter((u) => u.personId === personId);
      const spent = uses.reduce((n, u) => n + micros(u.costEur), 0);
      const max = uses.filter((u) => u.effort === "max").reduce((n, u) => n + micros(u.costEur), 0);
      const high = r.highContextSessions(own, personId);
      return {
        personId,
        delivered,
        reference: true,
        medianCostEur: cost,
        durationDays: r.days(own),
        reviewRounds: r.rounds(own),
        highContextSessions: high,
        maxEffortShare: spent > 0 ? max / spent : null,
        highCost: cost !== null && !!team && costRatio(cost, team) > 1 + r.t.personCostOver,
        manyHighContext: high >= r.t.personHighContextSessions,
      };
    });
};

/** Clientes, herramientas y personas de las entregadas del periodo, sin filtros (la barra). */
export const teamFacets = (input: TeamInput, range: PeriodRange): TeamFacets => {
  const units = teamUnits(input, range);
  const distinct = (values: readonly (string | null)[]): string[] => [
    ...new Set(values.filter((v): v is string => v !== null)),
  ];
  return {
    clientIds: distinct(units.map((u) => u.unit.clientId)),
    toolKinds: distinct(units.map((u) => u.toolKind)).sort(),
    personIds: distinct(units.map((u) => u.personId)),
  };
};

/**
 * Arma Equipo. `previous` nulo: no hay periodo con el que comparar (anterior al lanzamiento, D201) y
 * ni las variaciones ni H3 se evalúan. `personType`: el tipo de la tabla por persona; nulo, sin ella.
 * `activePersonIds`: quien ha usado IA en el periodo con los filtros puestos.
 */
export const teamSummary = (
  input: TeamInput & {
    readonly range: PeriodRange;
    readonly previous: PeriodRange | null;
    readonly filters: TeamFilters;
    readonly personType: string | null;
    readonly activePersonIds: readonly string[];
  },
): TeamSummary => {
  const r = reader(input);
  const all = teamUnits(input, input.range);
  const units = all.filter(matches(input.filters));
  const before = input.previous
    ? teamUnits(input, input.previous).filter(matches(input.filters))
    : null;
  const key = (u: TeamUnit) => typeKey(u.unit.type);
  const byType = groupBy(units, key);
  const previousByType = before && groupBy(before, key);

  const types = [...byType]
    .map(([k, list]) =>
      typeSummary(
        r,
        list[0]?.unit.type ?? null,
        list,
        previousByType && (previousByType.get(k) ?? []),
      ),
    )
    .sort(
      (a, b) =>
        Number(a.type === null) - Number(b.type === null) ||
        b.delivered - a.delivered ||
        typeKey(a.type).localeCompare(typeKey(b.type), "es"),
    );
  const tools = [...new Set(units.flatMap((u) => u.uses.map((x) => x.toolKind)))]
    .map((tool) => toolSummary(r, tool, units))
    .sort((a, b) => b.issues - a.issues || (a.toolKind < b.toolKind ? -1 : 1));

  return {
    delivered: units.length,
    types,
    tools,
    findings: findingsOf(r, byType, previousByType, [
      ...(input.previous ? monthsOf(input.previous) : []),
      ...monthsOf(input.range),
    ]),
    persons:
      input.personType === null
        ? []
        : personRows(
            r,
            all.filter(
              (u) =>
                u.unit.type === input.personType &&
                matches({ ...input.filters, personId: null })(u),
            ),
            input.activePersonIds,
          ),
  };
};
