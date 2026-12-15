import type { Transaction } from "../../../shared/db/client.ts";
import type { AsyncResult, Day, Id } from "../../../shared/kernel/index.ts";
import type { WindowShare } from "../domain/suggested-hours.ts";
import type { TrackerEntry } from "../domain/time-entry-export.ts";

export type PersonId = Id<"Person">;
export type LineId = Id<"TimesheetLine">;

/** Estado guardado de un día de «Horas». */
export interface StoredDay {
  readonly day: Day;
  readonly status: "open" | "confirmed";
  readonly confirmedAt: Date | null;
  readonly uses: number;
  readonly unresolved: number;
  /** Suma de los minutos de sus líneas (los editados o, si no, los sugeridos). */
  readonly minutes: number;
}

export interface StoredLine {
  readonly id: LineId;
  readonly chargeCodeId: string;
  readonly minutesSuggested: number;
  readonly minutesFinal: number | null;
  readonly uses: number;
  readonly windows: readonly WindowShare[];
}

/** Lo que una pasada calcula de un día abierto: el resumen y las líneas por tarea. */
export interface DaySnapshot {
  readonly uses: number;
  readonly unresolved: number;
  readonly lines: readonly {
    readonly chargeCodeId: string;
    readonly minutesSuggested: number;
    readonly uses: number;
    readonly windows: readonly WindowShare[];
  }[];
}

export interface TimesheetRepository {
  day(personId: PersonId, day: Day): Promise<{ day: StoredDay | null; lines: StoredLine[] }>;
  days(personId: PersonId, from: Day, to: Day): Promise<Map<Day, StoredDay>>;
  /**
   * Rehace un día abierto en una transacción con el bloqueo de sus líneas: `compute` lee los usos
   * ya con el bloqueo tomado, así la última pasada ve lo último. Un día confirmado no se toca
   * (`compute` no se llama). Las líneas que siguen conservan su id y sus minutos editados.
   */
  refresh(
    personId: PersonId,
    day: Day,
    compute: () => Promise<DaySnapshot>,
    at: Date,
  ): Promise<"refreshed" | "confirmed">;
  /** Minutos editados de una línea (`null`: vuelve a los sugeridos); `false` si no existe. */
  setMinutes(
    personId: PersonId,
    day: Day,
    lineId: LineId,
    minutes: number | null,
  ): Promise<boolean>;
  /** Dentro de la transacción que congela el día (attribution.confirmDay). */
  markConfirmed(tx: Transaction, personId: PersonId, day: Day, at: Date): Promise<void>;
  /** Dentro de la transacción que reabre el día (attribution.reopenDay). */
  markOpen(tx: Transaction, personId: PersonId, day: Day, at: Date): Promise<void>;
}

// ── Envío al gestor de tareas (P2.4a2, D160) ─────────────────────────────────────────────────

export type ExportStatus = "pending" | "sent" | "failed" | "deleted";
/** `transient`: red, 5xx o 429 (lo reintenta el cron); `rejected`: el gestor no la admite. */
export type ExportErrorKind = "transient" | "rejected";

export interface StoredExport {
  readonly id: Id<"TimeEntryExport">;
  readonly chargeCodeId: string;
  readonly hours: number;
  readonly externalId: string | null;
  readonly comments: string | null;
  readonly status: ExportStatus;
  readonly errorKind: ExportErrorKind | null;
  readonly error: string | null;
  readonly sentAt: Date | null;
}

export type ExportResult =
  | {
      readonly status: "sent" | "deleted";
      readonly externalId: string | null;
      readonly comments: string | null;
      /** Si hubo llamada al gestor (fija `sent_at`). */
      readonly called: boolean;
    }
  | { readonly status: "failed"; readonly errorKind: ExportErrorKind; readonly error: string };

export interface PersonDayRef {
  readonly personId: PersonId;
  readonly day: Day;
}

export interface ExportRepository {
  rows(personId: PersonId, day: Day): Promise<StoredExport[]>;
  /** Resultado del envío de una fila; `attempted_at` siempre. */
  record(id: StoredExport["id"], result: ExportResult, at: Date): Promise<void>;
  /**
   * Días confirmados con algo por enviar: filas `pending` y `failed` transitorias; con
   * `includeRejected`, también las rechazadas (al guardar una clave, D160).
   */
  pendingDays(filter: {
    readonly personId?: PersonId;
    readonly includeRejected: boolean;
  }): Promise<PersonDayRef[]>;
  /** Ids en el gestor de las entradas de Forge de la persona y día (aviso de jornada, F039). */
  forgeEntryIds(personId: PersonId, day: Day): Promise<string[]>;
  /** Si la persona tiene entradas de Forge vivas en el gestor (D120). */
  hasSentEntries(personId: PersonId): Promise<boolean>;
  lastSentAt(personId: PersonId): Promise<Date | null>;
  /**
   * Estado del envío de cada día confirmado del rango (D160): `failed` si alguna fila falló,
   * `pending` si queda alguna por enviar y `sent` si no; `rejected` si alguna fila fue rechazada.
   */
  dayExports(personId: PersonId, from: Day, to: Day): Promise<ReadonlyMap<Day, DayExport>>;
  /** Días confirmados con algún envío rechazado (contador de «Horas», D167). */
  rejectedDays(personId: PersonId): Promise<Day[]>;
}

export interface DayExport {
  readonly status: "pending" | "sent" | "failed";
  readonly rejected: boolean;
}

export type SinkError =
  | { readonly kind: "unauthorized" }
  | { readonly kind: "rejected"; readonly reason: string }
  | { readonly kind: "unavailable"; readonly reason: string };

export interface NewTrackerEntry {
  readonly taskExternalId: string;
  readonly day: Day;
  readonly hours: number;
  readonly comments: string;
}

/** Entradas de horas en el gestor con la clave de una persona (D18): lo que Forge escribe. */
export interface TimeEntrySinkSession {
  /** Entradas de la persona ese día (sin comentarios: solo si llevan la marca de Forge). */
  entriesOn(day: Day): AsyncResult<TrackerEntry[], SinkError>;
  create(entry: NewTrackerEntry): AsyncResult<string, SinkError>;
  /** Sin actividad: no pisa la que la persona eligiera en el gestor (D87). */
  update(
    externalId: string,
    change: { readonly hours: number; readonly comments: string },
  ): AsyncResult<"updated" | "gone", SinkError>;
  remove(externalId: string): AsyncResult<"deleted" | "gone", SinkError>;
}

export interface TimeEntrySink {
  session(secret: string): TimeEntrySinkSession;
}

/** Clave personal del gestor (identity): la válida de la persona y el aviso de un 401. */
export interface ExportKeys {
  keyOf(personId: PersonId): Promise<string | null>;
  markInvalid(personId: PersonId): Promise<void>;
}
