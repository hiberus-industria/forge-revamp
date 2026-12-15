import { addDecimal, DECIMAL_ZERO, type Decimal } from "../../../shared/kernel/index.ts";

/** De dónde sale la tarea de un uso (05): asignación manual, contexto activo o la issue. */
export type LineSource = "manual" | "active_context" | "work_item";
/** De dónde sale la issue de un uso (D98). */
export type IssueSource = "manual" | "active_context" | "branch";

/** La imputación de un uso tal como la lee «Horas»; `null` si el barrido aún no lo imputó. */
export interface UseAttribution {
  readonly status: "resolved" | "unresolved";
  readonly source: LineSource | null;
  readonly chargeCodeId: string | null;
  readonly workItemId: string | null;
  readonly workItemSource: IssueSource | null;
  readonly frozenAt: Date | null;
}

/** Un uso del día con lo que «Horas» necesita: contexto, imputación y coste. */
export interface DayUse {
  readonly id: string;
  readonly at: Date;
  readonly toolKind: string;
  readonly repository: string | null;
  readonly branch: string | null;
  readonly path: string | null;
  readonly attribution: UseAttribution | null;
  /** `null`: aún sin valorar. */
  readonly costEur: Decimal | null;
}

export type GroupKind = "branch" | "folder" | "none";

/**
 * Grupo «Sin tarea» (05): por repo y rama, por carpeta si no hay repo, o «sin carpeta». Solo dentro
 * del día: nada se recuerda para otros días (D85). La clave la devuelve la API y vuelve al asignar.
 */
export interface GroupOf {
  readonly key: string;
  readonly kind: GroupKind;
  readonly repository: string | null;
  readonly branch: string | null;
  readonly path: string | null;
}

export const groupOf = (u: Pick<DayUse, "repository" | "branch" | "path">): GroupOf => {
  if (u.repository) {
    return {
      key: `branch|${u.repository}|${u.branch ?? ""}`,
      kind: "branch",
      repository: u.repository,
      branch: u.branch,
      path: null,
    };
  }
  if (u.path) {
    return {
      key: `folder|${u.path}`,
      kind: "folder",
      repository: null,
      branch: null,
      path: u.path,
    };
  }
  return { key: "none", kind: "none", repository: null, branch: null, path: null };
};

/** Resuelto: su tarea. Sin resolver o sin imputar: su grupo «Sin tarea». */
export const isResolved = (u: DayUse): boolean => u.attribution?.status === "resolved";

/** Clave de reparto de las horas sugeridas: la tarea (`cc:`) o el grupo «Sin tarea» (`g:`). */
export const lineKeyOf = (u: DayUse): string =>
  isResolved(u) && u.attribution?.chargeCodeId
    ? `cc:${u.attribution.chargeCodeId}`
    : `g:${groupOf(u).key}`;

export const chargeCodeOfKey = (key: string): string | null =>
  key.startsWith("cc:") ? key.slice(3) : null;

/**
 * Uso que llegó después de confirmar el día (un dispositivo que estaba sin red): no cambia las horas
 * confirmadas (05, D70). Confirmar congela los usos del día con el mismo instante que guarda como
 * `confirmedAt`; uno que nace congelado después lleva el instante de su barrido, que es otro.
 */
export const isLate = (u: DayUse, confirmedAt: Date | null): boolean =>
  confirmedAt !== null &&
  u.attribution?.frozenAt != null &&
  u.attribution.frozenAt.getTime() !== confirmedAt.getTime();

/** Una procedencia dentro de una línea: misma fuente de la tarea y misma issue. */
export interface LineOrigin {
  readonly source: LineSource;
  readonly workItemId: string | null;
  readonly workItemSource: IssueSource | null;
  readonly uses: number;
  readonly costEur: Decimal;
  /** Usos asignados a mano (para «Deshacer», F072); vacío en las demás procedencias. */
  readonly manualUsageEventIds: readonly string[];
}

export interface LineUses {
  readonly chargeCodeId: string;
  readonly uses: number;
  readonly costEur: Decimal;
  readonly origins: readonly LineOrigin[];
}

export interface GroupUses extends GroupOf {
  readonly uses: number;
  readonly costEur: Decimal;
  readonly usageEventIds: readonly string[];
  /** Herramientas y cuántos usos de cada una (`opencode, 14 llamadas`). */
  readonly tools: readonly { readonly toolKind: string; readonly uses: number }[];
  /** Issues de los usos del grupo (una issue sin tarea: «la issue #56 no tiene tarea», D67). */
  readonly workItemIds: readonly string[];
}

const cost = (u: DayUse): Decimal => u.costEur ?? DECIMAL_ZERO;

/** Reparte los usos del día en líneas por tarea (con su procedencia) y grupos «Sin tarea». */
export const splitDay = (uses: readonly DayUse[]): { lines: LineUses[]; groups: GroupUses[] } => {
  const lines = new Map<
    string,
    { uses: number; costEur: Decimal; origins: Map<string, LineOrigin> }
  >();
  const groups = new Map<
    string,
    {
      group: GroupOf;
      uses: number;
      costEur: Decimal;
      ids: string[];
      tools: Map<string, number>;
      workItems: Set<string>;
    }
  >();
  for (const u of uses) {
    const a = u.attribution;
    if (a && isResolved(u) && a.chargeCodeId && a.source) {
      const line = lines.get(a.chargeCodeId) ?? {
        uses: 0,
        costEur: DECIMAL_ZERO,
        origins: new Map(),
      };
      line.uses += 1;
      line.costEur = addDecimal(line.costEur, cost(u));
      const originKey = `${a.source}|${a.workItemId ?? ""}`;
      const o = line.origins.get(originKey);
      line.origins.set(originKey, {
        source: a.source,
        workItemId: a.workItemId,
        workItemSource: a.workItemSource,
        uses: (o?.uses ?? 0) + 1,
        costEur: addDecimal(o?.costEur ?? DECIMAL_ZERO, cost(u)),
        manualUsageEventIds:
          a.source === "manual"
            ? [...(o?.manualUsageEventIds ?? []), u.id]
            : (o?.manualUsageEventIds ?? []),
      });
      lines.set(a.chargeCodeId, line);
      continue;
    }
    const group = groupOf(u);
    const g = groups.get(group.key) ?? {
      group,
      uses: 0,
      costEur: DECIMAL_ZERO,
      ids: [] as string[],
      tools: new Map<string, number>(),
      workItems: new Set<string>(),
    };
    g.uses += 1;
    g.costEur = addDecimal(g.costEur, cost(u));
    g.ids.push(u.id);
    g.tools.set(u.toolKind, (g.tools.get(u.toolKind) ?? 0) + 1);
    if (a?.workItemId) g.workItems.add(a.workItemId);
    groups.set(group.key, g);
  }
  return {
    lines: [...lines].map(([chargeCodeId, l]) => ({
      chargeCodeId,
      uses: l.uses,
      costEur: l.costEur,
      origins: [...l.origins.values()].sort((a, b) => b.uses - a.uses),
    })),
    groups: [...groups.values()]
      .map((g) => ({
        ...g.group,
        uses: g.uses,
        costEur: g.costEur,
        usageEventIds: g.ids,
        tools: [...g.tools]
          .map(([toolKind, n]) => ({ toolKind, uses: n }))
          .sort((a, b) => b.uses - a.uses || a.toolKind.localeCompare(b.toolKind)),
        workItemIds: [...g.workItems].sort(),
      }))
      .sort((a, b) => b.uses - a.uses || a.key.localeCompare(b.key)),
  };
};
