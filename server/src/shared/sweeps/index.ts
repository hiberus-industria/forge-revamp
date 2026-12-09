/** Puerto `sweeps.record` (D116): cada barrido periódico anota su inicio y su final. */
export interface SweepRecorder {
  started(job: string): Promise<void>;
  succeeded(job: string, result: { processed: number; configHash?: string }): Promise<void>;
  failed(job: string, error: string): Promise<void>;
}
