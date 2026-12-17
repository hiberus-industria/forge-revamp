import {
  addDecimal,
  compareDecimal,
  DECIMAL_ZERO,
  type Decimal,
  formatDecimal,
  isZero,
  roundDecimal,
} from "../../../shared/kernel/index.ts";

/** Marcador del comentario de coste (04, 05): así se edita el mismo y no se duplica. */
export const PR_COST_MARKER = "<!-- forge:pr-cost -->";

/** Coste de una PR por herramienta y partida (`reporting.v_change_request_costs`). */
export interface PrCostRow {
  readonly toolKind: string;
  /** Nula: uso sin tarea. */
  readonly chargeCodeId: string | null;
  readonly costEur: Decimal;
}

export interface PrCommentLabels {
  /** Nombre visible de una herramienta (`claude_code` → «Claude Code»). */
  readonly tool: (toolKind: string) => string;
  /** Línea de una partida («Redmine #4821 Migrar autenticación a OIDC»); nula si no se conoce. */
  readonly chargeCode: (chargeCodeId: string) => string | null;
}

/** `1234.5` → `1.234,50 €` (es-ES, con separador de miles también en cuatro cifras). */
export const formatEur = (amount: Decimal): string => {
  const [whole = "0", fraction = "00"] = formatDecimal(amount, 2).split(".");
  const negative = whole.startsWith("-");
  const digits = negative ? whole.slice(1) : whole;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "-" : ""}${grouped},${fraction} €`;
};

const sumBy = (rows: readonly PrCostRow[], key: (r: PrCostRow) => string | null) => {
  const out = new Map<string, Decimal>();
  for (const r of rows) {
    const k = key(r);
    if (k === null) continue;
    out.set(k, addDecimal(out.get(k) ?? DECIMAL_ZERO, r.costEur));
  }
  // De más a menos coste; a igual coste, por clave (determinista: el hash no cambia sin motivo).
  return [...out].sort(([ka, a], [kb, b]) => compareDecimal(b, a) || ka.localeCompare(kb));
};

/** Coste total de una PR. */
export const prTotal = (rows: readonly PrCostRow[]): Decimal =>
  rows.reduce((acc, r) => addDecimal(acc, r.costEur), DECIMAL_ZERO);

/** Una issue de cierre de la PR, con su tipo (D93). */
export interface ClosingIssue {
  readonly workItemId: string;
  readonly repository: string;
  readonly number: number;
  readonly type: string | null;
}

/** La línea de referencia (D37, D91, 11 § 8): «1,8 veces lo normal de una Feature.» y la ficha. */
export interface PrReference {
  readonly times: number;
  readonly type: string;
  /** Ficha de la issue en Forge; nula si el servidor no conoce su URL pública. */
  readonly url: string | null;
}

/**
 * Referencia de una PR (05 § Coste por PR, D189): solo si todas sus issues de cierre son del mismo
 * tipo y ese tipo tiene lo normal del coste (al menos 10 issues entregadas, invariante 11). Veces lo
 * normal = coste de la PR ÷ mediana del coste del tipo; enlaza a la ficha de la primera issue.
 */
export const prReference = (input: {
  readonly total: Decimal;
  readonly issues: readonly ClosingIssue[];
  readonly costMedian: (type: string) => number | null;
  readonly fichaUrl: (workItemId: string) => string | null;
}): PrReference | null => {
  const [first, ...rest] = [...input.issues].sort(
    (a, b) => a.repository.localeCompare(b.repository) || a.number - b.number,
  );
  const type = first?.type;
  if (!first || !type || rest.some((i) => i.type !== type)) return null;
  const median = input.costMedian(type);
  if (median === null || median <= 0) return null;
  return {
    times: Number(formatDecimal(input.total, 6)) / median,
    type,
    url: input.fichaUrl(first.workItemId),
  };
};

/** `1.84` → `1,8` (un decimal, 11 § 1). */
const formatTimes = (times: number): string =>
  (Math.round(times * 10) / 10).toFixed(1).replace(".", ",");

/**
 * Cuerpo del comentario (05 § Coste por PR, D37): total, desglose por herramienta sin nombres de
 * personas (D59, D83), una línea por tarea y, con referencia, lo normal de su tipo. `null` si la PR
 * no tiene coste y aún no hay comentario que actualizar.
 */
export const renderPrComment = (
  rows: readonly PrCostRow[],
  labels: PrCommentLabels,
  hasComment: boolean,
  reference: PrReference | null = null,
): string | null => {
  const total = prTotal(rows);
  if (isZero(roundDecimal(total, 2)) && !hasComment) return null;
  const lines = [PR_COST_MARKER, `**Coste de IA de esta PR: ${formatEur(total)}**`];
  const tools = sumBy(rows, (r) => r.toolKind).filter(([, c]) => !isZero(roundDecimal(c, 2)));
  if (tools.length > 0) {
    lines.push(tools.map(([kind, cost]) => `${labels.tool(kind)} ${formatEur(cost)}`).join(", "));
  }
  for (const [id] of sumBy(rows, (r) => r.chargeCodeId)) {
    const line = labels.chargeCode(id);
    if (line) lines.push(line);
  }
  if (reference && !isZero(roundDecimal(total, 2))) {
    const link = reference.url ? ` [Ver en Forge](${reference.url})` : "";
    lines.push(`${formatTimes(reference.times)} veces lo normal de una ${reference.type}.${link}`);
  }
  return lines.join("\n");
};
