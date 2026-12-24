/** Última pasada de cada job periódico (`sweep_runs`, D171): cada barrido periódico anota su inicio y su final. */
export interface SweepRecorder {
  started(job: string): Promise<void>;
  succeeded(job: string, result: { processed: number; configHash?: string }): Promise<void>;
  failed(job: string, error: string): Promise<void>;
  /** Huella de configuración que aplicó la última pasada que terminó bien (D117); `null` si ninguna. */
  lastConfigHash(job: string): Promise<string | null>;
  /** Cuándo terminó bien la última pasada; `null` si ninguna (p. ej. «Sincronizar» en Catálogo). */
  lastSucceededAt(job: string): Promise<Date | null>;
}
