// Envío de las horas confirmadas al gestor de tareas (D70, D87, D160): qué hacer con cada tarea-día
// a partir de lo que Forge recuerda haber enviado y de lo que hay en el gestor ese día. Puro: sin
// red ni base de datos.

/** Marca de las entradas de Forge en el gestor: así se reconocen al reconciliar (D70). */
export const FORGE_MARKER = "[Forge]";
/** Longitud máxima del comentario de una entrada en el gestor. */
export const COMMENTS_MAX = 255;

/**
 * Comentario de la entrada: la marca y las issues de la línea (`[Forge] #56 Título; #57 Otro`),
 * metadatos de las issues, nunca contenido (D4). Sin issues (asignada a mano a la tarea), solo la marca.
 */
export const entryComments = (
  items: readonly { readonly number: number; readonly title: string }[],
): string => {
  const seen = new Set<number>();
  const parts = [...items]
    .sort((a, b) => a.number - b.number)
    .filter((i) => !seen.has(i.number) && seen.add(i.number))
    .map((i) => `#${i.number} ${i.title.replace(/\s+/g, " ").trim()}`);
  const text = parts.length ? `${FORGE_MARKER} ${parts.join("; ")}` : FORGE_MARKER;
  return text.length <= COMMENTS_MAX ? text : `${text.slice(0, COMMENTS_MAX - 1).trimEnd()}…`;
};

/** Horas de una línea con dos decimales (los minutos son múltiplos de 15). */
export const hoursOf = (minutes: number): number => Math.round((minutes / 60) * 100) / 100;

/** Una entrada de la persona ese día en el gestor, sin su comentario (solo si lleva la marca). */
export interface TrackerEntry {
  readonly externalId: string;
  readonly taskExternalId: string | null;
  readonly hours: number;
  readonly forge: boolean;
}

/** Una tarea-día por llevar al gestor (`pending` o `failed`). */
export interface ExportRow {
  readonly taskExternalId: string;
  /** Lo que el gestor debe tener; 0: que no haya entrada de Forge. */
  readonly hours: number;
  readonly comments: string;
  /** Entrada que Forge creó o adoptó. */
  readonly externalId: string | null;
  /** Lo último que Forge envió como comentario. */
  readonly sentComments: string | null;
}

export type ExportAction =
  /** Ya está como debe: solo se marca enviada (o borrada, si debía no estar). */
  | { readonly kind: "none"; readonly externalId: string | null }
  | { readonly kind: "create" }
  /** `PUT`; si la entrada ya no existe (404), se crea de nuevo (D160). */
  | { readonly kind: "update"; readonly externalId: string }
  /** `DELETE`; un 404 cuenta como borrada. */
  | { readonly kind: "delete"; readonly externalId: string };

/**
 * Qué hacer con una fila. `entries` son las de la persona ese día en el gestor; `claimed`, los ids
 * que ya son de otras filas de Forge (no se adoptan dos veces). Sin `externalId` (nunca se creó o
 * el `POST` se quedó sin respuesta), antes de crear se adopta la entrada con la marca y la misma
 * tarea (reconciliación, D70). Las entradas sin la marca, de la persona, nunca se tocan.
 */
export const planExport = (
  row: ExportRow,
  entries: readonly TrackerEntry[],
  claimed: ReadonlySet<string>,
): ExportAction => {
  const own =
    row.externalId ??
    entries.find(
      (e) => e.forge && e.taskExternalId === row.taskExternalId && !claimed.has(e.externalId),
    )?.externalId ??
    null;
  if (row.hours === 0) {
    return own ? { kind: "delete", externalId: own } : { kind: "none", externalId: null };
  }
  if (!own) return { kind: "create" };
  const current = entries.find((e) => e.externalId === own);
  // Adoptada (sin comentario conocido) o cambiada: se envía. Si no aparece ese día, el PUT lo dirá.
  const same =
    current !== undefined &&
    current.taskExternalId === row.taskExternalId &&
    current.hours === row.hours &&
    row.externalId !== null &&
    row.sentComments === row.comments;
  return same ? { kind: "none", externalId: own } : { kind: "update", externalId: own };
};

/** Qué hay entre los envíos de un día, sin contar lo ya borrado del gestor. */
export interface DayExportFacts {
  /** Alguno, rechazado por el gestor: espera a la persona. */
  readonly rejected: boolean;
  /** Alguno, con un fallo pasajero: Forge lo repite solo. */
  readonly transient: boolean;
  readonly pending: boolean;
}

/** Estado del envío de un día: manda lo que necesita a la persona (D160). */
export type DayExportStatus = "pending" | "sent" | "retrying" | "failed";

export const dayExportStatus = (d: DayExportFacts): DayExportStatus => {
  if (d.rejected) return "failed";
  if (d.transient) return "retrying";
  return d.pending ? "pending" : "sent";
};
