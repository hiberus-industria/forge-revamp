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

/**
 * Cuerpo del comentario (05 § Coste por PR, D37): total, desglose por herramienta sin nombres de
 * personas (D59, D83) y una línea por tarea. `null` si la PR no tiene coste y aún no hay comentario
 * que actualizar. La línea de «veces lo normal» llega en P3.4b.
 */
export const renderPrComment = (
  rows: readonly PrCostRow[],
  labels: PrCommentLabels,
  hasComment: boolean,
): string | null => {
  const total = rows.reduce((acc, r) => addDecimal(acc, r.costEur), DECIMAL_ZERO);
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
  return lines.join("\n");
};
