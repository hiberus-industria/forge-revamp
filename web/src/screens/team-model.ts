// Equipo (09 § Equipo, 11 § 5–5.4, visual-direction § Equipo), sin React: periodos, titular,
// entradilla, hallazgos, trazos típicos y las filas de las cinco vistas. Qué es un hallazgo, qué va en
// rojo y qué no tiene referencia ya viene de la API; aquí solo se rellenan las plantillas.
import type { components } from "../api/schema.gen.ts";
import { type CivilDate, formatEuro, formatNumber, monthName } from "../locale.ts";
import { capital, issueRef, rangeName, shift } from "./projects-model.ts";
import { toolName } from "./timesheet-model.ts";

export type TeamDashboard = components["schemas"]["TeamDashboard"];
export type TeamType = components["schemas"]["TeamType"];
export type TeamTool = components["schemas"]["TeamTool"];
export type TeamPerson = components["schemas"]["TeamPerson"];
export type Finding = components["schemas"]["TeamFinding"];
export type FindingGroup = components["schemas"]["TeamFindingGroup"];
export type Typical = components["schemas"]["TypicalIssue"];
type Normal = components["schemas"]["Normal"];
type Share = components["schemas"]["TeamShare"];
type Trend = components["schemas"]["TeamTrend"];
type Range = { readonly from: string; readonly to: string };

// ---- Periodo.

/** Filtro de periodo en la URL; sin él, 3 meses. */
export type TeamPeriod = "month" | "quarter" | "half";

/** `period` de la API (09 § Periodos de los filtros). */
export const teamPeriodQuery = (filter: TeamPeriod, today: CivilDate): string => {
  const now = shift(today, 0);
  if (filter === "month") return now;
  return `${shift(today, filter === "quarter" ? -2 : -5)}..${now}`;
};

/** Chips: «Diciembre», «3 meses» y «6 meses». */
export const teamPeriodOptions = (today: CivilDate): { id: TeamPeriod; label: string }[] => [
  { id: "month", label: capital(monthName(today.month)) },
  { id: "quarter", label: "3 meses" },
  { id: "half", label: "6 meses" },
];

/** «en noviembre» o «de junio a agosto», detrás de «que» o «frente a …». */
const inRange = (r: Range): string => (r.from === r.to ? `en ${rangeName(r)}` : rangeName(r));
/** «noviembre» o «jun–ago», para una cabecera de tabla. */
export const shortRange = (r: Range): string => {
  const month = (p: string) => monthName(Number(p.slice(5, 7)));
  return r.from === r.to
    ? month(r.from)
    : `${month(r.from).slice(0, 3)}–${month(r.to).slice(0, 3)}`;
};

// ---- Tipos de issue: el género de cada uno (11 § 5.2).

interface TypeWords {
  /** «Feature», «Issues sin tipo». */
  readonly name: string;
  /** «las Feature», «los Bug», «las issues sin tipo». */
  readonly the: string;
  /** «una Feature», «un Bug». */
  readonly one: string;
  /** Terminación de «entregad-», «típic-». */
  readonly end: "as" | "os";
}

const MASCULINE: ReadonlySet<string> = new Set(["Bug"]);

export const typeWords = (type: string | null): TypeWords => {
  if (type === null) {
    return {
      name: "Issues sin tipo",
      the: "las issues sin tipo",
      one: "una issue sin tipo",
      end: "as",
    };
  }
  return MASCULINE.has(type)
    ? { name: type, the: `los ${type}`, one: `un ${type}`, end: "os" }
    : { name: type, the: `las ${type}`, one: `una ${type}`, end: "as" };
};

export const typeName = (type: string | null): string => type ?? "Sin tipo";

// ---- Cifras.

const decimal = new Intl.NumberFormat("es-ES", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
  useGrouping: "always",
});
const oneDecimal = (n: number): number => Math.round(n * 10) / 10;
const pct = (share: number): string => `${Math.round(share * 100)}\u00a0%`;
/** Como mucho un decimal: «1,5». */
export const figure = (n: number): string => formatNumber(oneDecimal(n));

/** Días de una mediana, con un decimal (D182): «1,5 días», «1 día». */
export const daysText = (n: number): string => {
  const d = oneDecimal(n);
  if (d === 0) return "menos de un día";
  return d === 1 ? "1\u00a0día" : `${figure(n)}\u00a0días`;
};

const roundsText = (n: number): string =>
  oneDecimal(n) === 1 ? "1 ronda de revisión" : `${figure(n)} rondas de revisión`;

const issuesText = (n: number): string => (n === 1 ? "1 issue" : `${formatNumber(n)} issues`);

export const deliveredText = (n: number, type: string | null): string =>
  `${formatNumber(n)} entregad${n === 1 ? typeWords(type).end.slice(0, 1) : typeWords(type).end}`;

// ---- Hallazgos (11 § 5.2).

/** «cuestan 2,1 veces más» o, a la baja, «cuestan un 20 % menos». */
const costs = (verb: "cuesta" | "cuestan", ratio: number): string =>
  ratio >= 1 ? `${verb} ${decimal.format(ratio)} veces más` : `${verb} un ${pct(1 - ratio)} menos`;

const lasts = (f: Finding): string => {
  const [a, b] = [f.group.durationDays, f.rest.durationDays];
  if (a === null || b === null) return "";
  return oneDecimal(a) === oneDecimal(b)
    ? " y tarda lo mismo"
    : ` y tarda ${daysText(a)} frente a ${daysText(b)}`;
};

type Compared = Pick<TeamDashboard, "previous">;

export const findingTitle = (f: Finding, d: Compared): string => {
  const { the } = typeWords(f.type);
  switch (f.rule) {
    case "full_context":
      return `Las sesiones con el contexto lleno ${costs("cuestan", f.ratio)}.`;
    case "effort":
      return `En ${the}, el esfuerzo alto o máximo ${costs("cuesta", f.ratio)}${lasts(f)}.`;
    case "trend": {
      const change = `un ${pct(Math.abs(f.ratio - 1))} ${f.ratio < 1 ? "menos" : "más"}`;
      return `${capital(the)} cuestan ${change} que ${d.previous ? inRange(d.previous) : "antes"}.`;
    }
    case "compactions":
      return `${capital(the)} con muchas compactaciones ${costs("cuestan", f.ratio)}.`;
  }
};

const findingFigures = (f: Finding, d: Compared): string => {
  const rest =
    f.rule === "effort"
      ? "con esfuerzo medio o bajo"
      : f.rule === "trend"
        ? d.previous
          ? inRange(d.previous)
          : "antes"
        : "del resto";
  return `${formatEuro(f.group.medianCostEur)} de mediana, frente a ${formatEuro(f.rest.medianCostEur)} ${rest}.`;
};

/** La nota fija de la hoja: qué se compara. */
export const findingNote = (f: Finding): string => {
  const { name, the, end } = typeWords(f.type);
  const delivered = `${name} entregad${end}`;
  switch (f.rule) {
    case "full_context":
      return `${delivered} según si alguna de sus sesiones tuvo 3 o más llamadas por encima del 70 % de contexto.`;
    case "effort":
      return `${delivered} según su esfuerzo dominante, el que se lleva más coste de la issue.`;
    case "trend":
      return `Coste mediano de ${the} entregad${end} en cada ${byMonth(f) ? "mes" : "periodo"}.`;
    case "compactions":
      return `${delivered} según si acumulan 3 compactaciones o más.`;
  }
};

/** Una barra por mes solo si todos los meses tienen referencia (invariante 11). */
export const byMonth = (f: Finding): boolean =>
  f.months.length > 0 && f.months.every((m) => m.costEur.median !== null);

/** Cómo se llama cada grupo: «Feature con el contexto lleno» y «Feature sin contexto lleno». */
export const groupLabels = (
  f: Finding,
  d: Pick<TeamDashboard, "previous" | "from" | "to">,
): { group: string; rest: string } => {
  const { name } = typeWords(f.type);
  switch (f.rule) {
    case "full_context":
      return { group: `${name} con el contexto lleno`, rest: `${name} sin contexto lleno` };
    case "effort":
      return {
        group: `${name} con esfuerzo alto o máximo`,
        rest: `${name} con esfuerzo medio o bajo`,
      };
    case "trend":
      return {
        group: `${name} ${inRange(d)}`,
        rest: d.previous ? `${name} ${inRange(d.previous)}` : name,
      };
    case "compactions":
      return {
        group: `${name} con 3 compactaciones o más`,
        rest: `${name} con menos de 3 compactaciones`,
      };
  }
};

export interface FindingBar {
  readonly key: string;
  readonly label: string;
  readonly cost: string;
  readonly sub: string;
  /** 0–1 sobre la barra más larga de la hoja. */
  readonly width: number;
  /** El grupo del que habla el título: en tinta; el otro, en grafito. */
  readonly strong: boolean;
}

/** Las barras de la hoja de un hallazgo. */
export const findingBars = (
  f: Finding,
  d: Pick<TeamDashboard, "previous" | "from" | "to">,
): FindingBar[] => {
  const scale = (values: readonly number[]) => {
    const max = Math.max(0, ...values);
    return (v: number) => (max > 0 ? v / max : 0);
  };
  if (byMonth(f)) {
    const width = scale(f.months.map((m) => m.costEur.median ?? 0));
    return f.months.map(({ period, costEur }) => ({
      key: period,
      label: capital(monthName(Number(period.slice(5, 7)))),
      cost: formatEuro(costEur.median ?? 0),
      sub: issuesText(costEur.sample),
      width: width(costEur.median ?? 0),
      strong: period >= d.from,
    }));
  }
  const labels = groupLabels(f, d);
  const width = scale([f.group.medianCostEur, f.rest.medianCostEur]);
  const bar = (key: "group" | "rest"): FindingBar => {
    const g = f[key];
    const extra = [
      g.durationDays === null ? null : `${daysText(g.durationDays)} de mediana`,
      g.reviewRounds === null ? null : roundsText(g.reviewRounds),
    ].filter((t) => t !== null);
    return {
      key,
      label: labels[key],
      cost: formatEuro(g.medianCostEur),
      sub: [issuesText(g.issues), ...extra].join(", "),
      width: width(g.medianCostEur),
      strong: key === "group",
    };
  };
  return f.rule === "trend" ? [bar("rest"), bar("group")] : [bar("group"), bar("rest")];
};

// ---- Cabecera (11 § 5).

/** «De octubre a diciembre, 82 issues entregadas». */
export const teamContext = (d: Pick<TeamDashboard, "from" | "to" | "delivered">): string => {
  const when = capital(rangeName(d));
  if (d.delivered === 0) return when;
  return `${when}, ${d.delivered === 1 ? "una issue entregada" : `${formatNumber(d.delivered)} issues entregadas`}`;
};

/** El tipo con referencia y más entregadas: el del titular sin hallazgos. */
const main = (d: TeamDashboard): TeamType | null =>
  d.types
    .filter((t) => t.reference)
    .reduce<TeamType | null>((a, t) => (a === null || t.delivered > a.delivered ? t : a), null);

export const teamTitle = (d: TeamDashboard, filtered: boolean): string => {
  const [headline] = d.findings;
  if (headline) return findingTitle(headline, d);
  if (d.delivered === 0) {
    return filtered
      ? "Ninguna issue entregada cumple los filtros."
      : `Aún no hay issues entregadas ${inRange(d)}.`;
  }
  const type = main(d);
  if (!type || type.costEur.median === null) {
    return `Aún no hay ${d.minSample} issues entregadas del mismo tipo para comparar.`;
  }
  const days = type.durationDays.median;
  const cycle = days === null ? "" : ` y tarda ${daysText(days)}`;
  return `${capital(typeWords(type.type).one)} cuesta ${formatEuro(type.costEur.median)} de mediana${cycle}.`;
};

const list = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} y ${names.at(-1)}`;

export const teamLead = (d: TeamDashboard): string => {
  const [headline] = d.findings;
  if (headline) {
    const { group, rest, rule, type } = headline;
    const [a, b] = [group.reviewRounds, rest.reviewRounds];
    if (rule === "full_context" && a !== null && b !== null && oneDecimal(a) !== oneDecimal(b)) {
      return `${capital(typeWords(type).the)} que las tienen pasan por ${roundsText(a)}, frente a ${figure(b)} del resto.`;
    }
    return findingFigures(headline, d);
  }
  if (d.delivered === 0) {
    return "Una issue cuenta como entregada cuando se cierra como completada en GitHub.";
  }
  if (hasReference(d)) {
    return `Ningún grupo de ${d.minSample} issues o más se separa al menos un 10\u00a0% del resto.`;
  }
  const most = Math.max(...d.types.map((t) => t.delivered));
  const closest = d.types.filter((t) => t.delivered === most).map((t) => typeName(t.type));
  return closest.length === 1
    ? `El tipo que más se acerca es ${closest[0]}, con ${most}.`
    : `Los tipos que más se acercan son ${list(closest)}, con ${most}.`;
};

export const hasReference = (d: Pick<TeamDashboard, "types">): boolean =>
  d.types.some((t) => t.reference);

// ---- Trazos típicos (11 § 5.3).

export interface TypicalRow {
  readonly key: string;
  readonly label: string;
  readonly sub: string;
  readonly issue: Typical;
}

/** «Dos Feature típicas, día a día»: una por grupo del titular; nula sin hallazgo. */
export const typicalPair = (d: TeamDashboard): { title: string; rows: TypicalRow[] } | null => {
  const [f] = d.findings;
  if (!f?.group.typical || !f.rest.typical) return null;
  const { name, end } = typeWords(f.type);
  const labels = groupLabels(f, d);
  const row = (key: "group" | "rest", issue: Typical): TypicalRow => ({
    key,
    label: labels[key],
    sub: issuesText(f[key].issues),
    issue,
  });
  const noun = f.type === null ? "issues sin tipo" : name;
  return {
    title: `Dos ${noun} típic${end}, día a día`,
    rows: [row("rest", f.rest.typical), row("group", f.group.typical)],
  };
};

export const normalRows = (d: TeamDashboard): TypicalRow[] =>
  d.types.flatMap((t) =>
    t.typical
      ? [
          {
            key: typeName(t.type),
            label: typeName(t.type),
            sub: deliveredText(t.delivered, t.type),
            issue: t.typical,
          },
        ]
      : [],
  );

/** «4 días y 1 ronda de revisión.»; sin revisiones, «4 días, sin revisión.»; sin PR, nada. */
export const typicalSummary = (t: Typical): string | null => {
  if (t.durationDays === null || t.reviewRounds === null) return null;
  const d = Math.round(t.durationDays);
  const days = d === 0 ? "Menos de un día" : d === 1 ? "1\u00a0día" : `${d}\u00a0días`;
  return t.reviewRounds === 0
    ? `${days}, sin revisión.`
    : `${days} y ${roundsText(t.reviewRounds)}.`;
};

/** «Migrar autenticación, picking #142». */
export const typicalRef = (t: Typical): string => `${t.title}, ${issueRef(t)}`;

// ---- Cuánto falta para comparar: lo primero que ve el equipo.

/** «Faltan 6.», «Falta una.». */
export const missingText = (t: Pick<TeamType, "delivered">, minSample: number): string => {
  const n = Math.max(0, minSample - t.delivered);
  return n === 1 ? "Falta una." : `Faltan ${n}.`;
};

// ---- Las vistas (11 § 5.1): por tipo, modelo y esfuerzo, y por herramienta.

export const NO_REFERENCE = "sin referencia";

export interface Cell {
  readonly text: string;
  /** Sin 10 issues en esta medida (invariante 11): en grafito. */
  readonly missing: boolean;
  readonly red: boolean;
}

const cell = (text: string | null, red = false): Cell =>
  text === null ? { text: NO_REFERENCE, missing: true, red: false } : { text, missing: false, red };
const of = (n: Normal, format: (v: number) => string): Cell =>
  cell(n.median === null ? null : format(n.median));
const share = (s: Share): Cell => cell(s.share === null ? null : pct(s.share), s.red);

/** «+9 % frente a jul–sep», «igual que en noviembre»; nulo sin periodo comparable (D201). */
const change = (t: Trend, previous: Range | null): { text: string; red: boolean } | null => {
  if (t.change === null || previous === null) return null;
  const n = Math.round(Math.abs(t.change) * 100);
  const text = n === 0 ? "igual" : `${t.change > 0 ? "+" : "−"}${n}\u00a0%`;
  return { text: `${text} frente a ${shortRange(previous)}`, red: t.rise };
};

export interface Row {
  readonly key: string;
  readonly label: string;
  readonly sub: string | null;
  readonly cells: readonly Cell[];
}
export interface Table {
  readonly title: string;
  readonly head: readonly string[];
  readonly rows: readonly Row[];
  readonly note: string;
}

const withReference = (d: TeamDashboard): TeamType[] => d.types.filter((t) => t.reference);

/** Una medida (fila) con la cifra de cada tipo (columna) y, al lado, qué mide. */
export interface MatrixRow {
  readonly label: string;
  readonly note: string;
  readonly cells: readonly (Cell & {
    /** Lo que cambia frente al periodo anterior. */
    readonly change: { readonly text: string; readonly red: boolean } | null;
  })[];
}

/** Las vistas 1 a 3 en una sola tabla: los tipos con referencia, en columnas. */
export interface Matrix {
  readonly types: readonly { readonly key: string; readonly label: string; readonly sub: string }[];
  readonly groups: readonly { readonly title: string; readonly rows: readonly MatrixRow[] }[];
  /** «Aún sin referencia: Task, 8 de 10; Sin tipo, 1 de 10.» */
  readonly missing: string | null;
}

export const typeMatrix = (d: TeamDashboard): Matrix => {
  const types = withReference(d);
  const row = (
    label: string,
    note: string,
    value: (t: TeamType) => Cell,
    trend?: (t: TeamType) => Trend,
  ): MatrixRow => ({
    label,
    note,
    cells: types.map((t) => ({
      ...value(t),
      change: trend ? change(trend(t), d.previous) : null,
    })),
  });
  const short = d.types.filter((t) => !t.reference);
  return {
    types: types.map((t) => ({
      key: typeName(t.type),
      label: typeName(t.type),
      sub: deliveredText(t.delivered, t.type),
    })),
    groups: [
      {
        title: "Coste y ciclo",
        rows: [
          row(
            "Coste mediano",
            "Lo que cuesta en IA la issue de en medio.",
            (t) => of(t.costEur, formatEuro),
            (t) => t.costEur,
          ),
          row(
            "Ciclo",
            "De la rama creada al merge.",
            (t) => of(t.durationDays, daysText),
            (t) => t.durationDays,
          ),
        ],
      },
      {
        title: "Qué salió",
        rows: [
          row("Rondas de revisión", "Commits distintos revisados por personas, sin bots.", (t) =>
            of(t.reviewRounds, figure),
          ),
          row("CI en rojo", "PR con el CI en rojo antes del merge.", (t) => share(t.ciRed)),
          row("PR sin merge", "PR cerradas sin integrar.", (t) => share(t.closedUnmerged)),
          row("Reabiertas", "Issues reabiertas tras cerrarse.", (t) => share(t.reopened)),
        ],
      },
      {
        title: "Cómo se trabajó",
        rows: [
          row("Contexto máximo", "El pico de sus sesiones, sobre el límite del modelo.", (t) =>
            of(t.peakContextPct, (v) => pct(v / 100)),
          ),
          row(
            "Sesiones con contexto alto",
            "En total: 3 o más llamadas por encima del 70\u00a0%.",
            (t) =>
              cell(t.highContextSessions === null ? null : formatNumber(t.highContextSessions)),
          ),
          row("Compactaciones", "Veces que hubo que resumir la conversación.", (t) =>
            of(t.compactions, figure),
          ),
          row("Turnos", "Mensajes de la persona.", (t) => of(t.userTurns, figure)),
          row("Coste en subagentes", "Parte del coste que no es del hilo principal.", (t) =>
            of(t.subagentShare, pct),
          ),
          row("Caché", "Contexto que ya estaba leído.", (t) => of(t.cacheRate, pct)),
        ],
      },
    ],
    missing:
      short.length === 0
        ? null
        : `Aún sin referencia: ${short
            .map((t) => `${typeName(t.type)}, ${t.delivered} de ${d.minSample}`)
            .join("; ")}.`,
  };
};

/** Vista 5. */
export const toolTable = (d: TeamDashboard): Table | null => {
  if (!d.tools.some((t) => t.costEur.median !== null || t.issues >= d.minSample)) return null;
  return {
    title: "Por herramienta",
    head: ["Herramienta", "Coste por issue", "Rondas", "CI en rojo", "Reabiertas"],
    rows: d.tools.map((t) => ({
      key: t.toolKind,
      label: toolName(t.toolKind),
      sub: toolSub(t, d.minSample),
      cells: [
        of(t.costEur, formatEuro),
        of(t.reviewRounds, figure),
        share(t.ciRed),
        share(t.reopened),
      ],
    })),
    note: "El coste es la mediana de lo que costó la herramienta en las issues donde se usó. Lo demás cuenta en la herramienta de más coste de cada issue. Mezcla tipos de issue: compárese con cuidado.",
  };
};

const toolSub = (t: TeamTool, minSample: number): string => {
  if (t.issues === 0) return "en ninguna issue es la de más coste";
  return t.issues < minSample
    ? `${issuesText(t.issues)}, hacen falta ${minSample}`
    : issuesText(t.issues);
};

// ---- Vista 4: reparto del coste por modelo y esfuerzo.

const HIGH: ReadonlySet<string> = new Set(["high", "max"]);
const MAX_PARTS = 4;

export interface MixTable {
  /** Las cuatro partes de más coste y «Otros». */
  readonly legend: readonly string[];
  readonly hasRest: boolean;
  readonly rows: readonly {
    readonly key: string;
    readonly label: string;
    /** 0–1, en el orden de la leyenda. */
    readonly parts: readonly number[];
    readonly high: string;
    readonly text: string;
  }[];
  readonly note: string;
}

type Mix = TeamType["mix"][number];
const partLabel = (m: Mix): string => {
  const model = m.modelName ?? m.modelId ?? "Modelo sin identificar";
  if (m.effort === null) return `${model}, sin dato de esfuerzo`;
  return `${model}, ${HIGH.has(m.effort) ? "alto o máximo" : "medio o bajo"}`;
};

export const mixTable = (d: TeamDashboard): MixTable => {
  const types = withReference(d);
  const totals = new Map<string, number>();
  for (const m of types.flatMap((t) => t.mix)) {
    totals.set(partLabel(m), (totals.get(partLabel(m)) ?? 0) + m.share);
  }
  const ranked = [...totals].sort((a, b) => b[1] - a[1]).map(([label]) => label);
  // Una sola parte de más no se agrupa en «Otros»: va con su nombre.
  const named = ranked.length === MAX_PARTS + 1 ? ranked : ranked.slice(0, MAX_PARTS);
  const hasRest = ranked.length > named.length;
  const legend = hasRest ? [...named, "Otros"] : named;
  return {
    legend,
    hasRest,
    rows: types.map((t) => {
      const parts = legend.map((label, i) =>
        t.mix
          .filter((m) =>
            hasRest && i === named.length ? !named.includes(partLabel(m)) : partLabel(m) === label,
          )
          .reduce((n, m) => n + m.share, 0),
      );
      const high = t.mix.filter((m) => m.effort !== null && HIGH.has(m.effort));
      return {
        key: typeName(t.type),
        label: typeName(t.type),
        parts,
        high: pct(high.reduce((n, m) => n + m.share, 0)),
        text: legend
          .flatMap((label, i) => ((parts[i] ?? 0) > 0 ? [`${label}, ${pct(parts[i] ?? 0)}`] : []))
          .join("; "),
      };
    }),
    note: "El esfuerzo es el nivel de razonamiento de cada llamada. Los usos sin ese dato (versiones antiguas, parte de Copilot en VS Code) van aparte.",
  };
};

// ---- Por persona (11 § 5.4, solo managers).

export const personTable = (
  persons: NonNullable<TeamDashboard["persons"]>,
): Table & {
  /** Quien aún no llega a la muestra: cuántas lleva, sin cifras. */
  readonly short: readonly { readonly id: string; readonly name: string; readonly n: number }[];
} => ({
  title: `${persons.type} por persona`,
  short: persons.rows
    .filter((p) => !p.reference)
    .map((p) => ({ id: p.id, name: p.name, n: p.delivered })),
  head: [
    "Persona",
    "Coste mediano",
    "Días",
    "Rondas",
    "Sesiones con contexto alto",
    "En esfuerzo máximo",
  ],
  rows: persons.rows
    .filter((p) => p.reference)
    .map((p) => ({
      key: p.id,
      label: p.name,
      sub: issuesText(p.delivered),
      cells: [
        cell(p.medianCostEur === null ? null : formatEuro(p.medianCostEur), p.highCost),
        of(p.durationDays, figure),
        of(p.reviewRounds, figure),
        cell(
          p.highContextSessions === null ? null : formatNumber(p.highContextSessions),
          p.manyHighContext,
        ),
        cell(p.maxEffortShare === null ? null : pct(p.maxEffortShare)),
      ],
    })),
  note: "Cada issue es de la persona que más gastó en ella, con su coste total. Las sesiones y el esfuerzo son solo de sus usos.",
});
