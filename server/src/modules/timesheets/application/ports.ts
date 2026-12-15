import type { Transaction } from "../../../shared/db/client.ts";
import type { Day, Id } from "../../../shared/kernel/index.ts";
import type { WindowShare } from "../domain/suggested-hours.ts";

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
