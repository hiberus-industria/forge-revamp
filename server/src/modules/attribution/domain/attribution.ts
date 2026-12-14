import type { Id } from "../../../shared/kernel/index.ts";

/** Partida (tarea Redmine): el destino de toda imputación (D85). */
export type ChargeCodeId = Id<"ChargeCode">;
/** Unidad de trabajo (issue): la parte de análisis (D88, D98). */
export type WorkItemId = Id<"WorkItem">;

/** De dónde sale la partida (parte B). */
export type ChargeCodeSource = "manual" | "active_context" | "work_item";
/** De dónde sale la issue (parte A). */
export type WorkItemSource = "manual" | "active_context" | "branch";

/** Hacia dónde apunta una asignación manual o un contexto activo: una tarea o una issue. */
export type Target =
  | { readonly kind: "charge_code"; readonly id: ChargeCodeId }
  | { readonly kind: "work_item"; readonly id: WorkItemId };

/**
 * Resultado de imputar un consumo (05): dos partes independientes (D98). Una imputación resuelta
 * tiene exactamente una partida (invariante 3); la issue es opcional en los dos casos (invariante 4).
 */
export type Resolution =
  | {
      readonly status: "resolved";
      readonly source: ChargeCodeSource;
      readonly chargeCodeId: ChargeCodeId;
      readonly workItemId: WorkItemId | null;
      readonly workItemSource: WorkItemSource | null;
    }
  | {
      readonly status: "unresolved";
      readonly source: null;
      readonly chargeCodeId: null;
      readonly workItemId: WorkItemId | null;
      readonly workItemSource: WorkItemSource | null;
    };

/**
 * Asignación manual de un consumo desde «Horas» (D70): cada parte por separado (D98), al menos una.
 * Asignar una tarea conserva la issue elegida a mano; asignar una issue quita la tarea elegida a
 * mano, porque la nueva decisión es la issue y su tarea.
 */
export interface ManualAssignment {
  readonly chargeCodeId: ChargeCodeId | null;
  readonly workItemId: WorkItemId | null;
}

export const assignTo = (current: ManualAssignment | null, target: Target): ManualAssignment =>
  target.kind === "charge_code"
    ? { chargeCodeId: target.id, workItemId: current?.workItemId ?? null }
    : { chargeCodeId: null, workItemId: target.id };

/** «Ahora estoy con X» (`forge use`, D5): vale para los consumos de su ventana. */
export interface ActiveContext {
  /** `null`: en todos los dispositivos de la persona. */
  readonly deviceId: string | null;
  readonly target: Target;
  readonly startsAt: Date;
  /** `null`: sigue abierto. */
  readonly endsAt: Date | null;
}

/**
 * Contexto activo de un consumo: el que cubre su instante (`[inicio, fin)`) en su dispositivo o en
 * todos. Si se solapan, el que empezó más tarde (el nuevo cierra el anterior, 03).
 */
export const activeContextAt = (
  contexts: readonly ActiveContext[],
  at: Date,
  deviceId: string,
): ActiveContext | null => {
  let found: ActiveContext | null = null;
  for (const c of contexts) {
    if (c.deviceId !== null && c.deviceId !== deviceId) continue;
    if (at < c.startsAt || (c.endsAt !== null && at >= c.endsAt)) continue;
    if (!found || c.startsAt > found.startsAt) found = c;
  }
  return found;
};

/** Lo que `resolve` necesita del catálogo, ya cargado. */
export interface CatalogView {
  /** Partida del campo «Redmine» de la issue; `null` si no tiene o la issue no existe. */
  chargeCodeOf(workItemId: WorkItemId): ChargeCodeId | null;
  /** La partida admite imputación: abierta, no borrada, proyecto sin archivar (D119, D147). */
  usable(chargeCodeId: ChargeCodeId): boolean;
}

export interface ResolveInput {
  readonly manual: ManualAssignment | null;
  /** Contexto activo que cubre el consumo, si hay. */
  readonly context: Target | null;
  /** Issue por la rama: vinculada oficialmente o por el número del nombre (05, A.3). */
  readonly branchWorkItem: WorkItemId | null;
  readonly catalog: CatalogView;
}

/**
 * `resolve(event)` (05 § algoritmo), sin el paso 0: quien llama no evalúa los usos congelados (D70).
 *
 * A. Issue: asignación manual → contexto activo → rama.
 * B. Tarea: asignación manual (su tarea o la de su issue) → contexto activo (ídem) → tarea de la
 *    issue de A. Una tarea que no admite imputación no cuenta y se prueba el paso siguiente (D119).
 */
export const resolve = ({ manual, context, branchWorkItem, catalog }: ResolveInput): Resolution => {
  const contextWorkItem = context?.kind === "work_item" ? context.id : null;
  const [workItemId, workItemSource]: [WorkItemId | null, WorkItemSource | null] =
    manual?.workItemId
      ? [manual.workItemId, "manual"]
      : contextWorkItem
        ? [contextWorkItem, "active_context"]
        : branchWorkItem
          ? [branchWorkItem, "branch"]
          : [null, null];

  const taskOf = (direct: ChargeCodeId | null, workItem: WorkItemId | null) => {
    const id = direct ?? (workItem ? catalog.chargeCodeOf(workItem) : null);
    return id && catalog.usable(id) ? id : null;
  };
  const steps: [ChargeCodeSource, ChargeCodeId | null][] = [
    ["manual", manual ? taskOf(manual.chargeCodeId, manual.workItemId) : null],
    [
      "active_context",
      context ? taskOf(context.kind === "charge_code" ? context.id : null, contextWorkItem) : null,
    ],
    ["work_item", taskOf(null, workItemId)],
  ];
  for (const [source, chargeCodeId] of steps) {
    if (chargeCodeId) {
      return { status: "resolved", source, chargeCodeId, workItemId, workItemSource };
    }
  }
  return { status: "unresolved", source: null, chargeCodeId: null, workItemId, workItemSource };
};

export const sameResolution = (a: Resolution, b: Resolution): boolean =>
  a.status === b.status &&
  a.source === b.source &&
  a.chargeCodeId === b.chargeCodeId &&
  a.workItemId === b.workItemId &&
  a.workItemSource === b.workItemSource;
