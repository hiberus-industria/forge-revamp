import type { SweepRecorder } from "../../../shared/sweeps/index.ts";

/** Job `reporting.refresh` (07 § Vistas de lectura): rehace las vistas materializadas. */
export const REFRESH_JOB = "reporting.refresh";

export interface ReadModels {
  /**
   * Huella de lo que alimenta las vistas (ingesta, imputación, valoración, catálogo de GitHub,
   * «Horas» y horas de Redmine): si no cambia, no hay nada que rehacer.
   */
  fingerprint(): Promise<string>;
  /** `REFRESH MATERIALIZED VIEW CONCURRENTLY` de cada vista, en orden; devuelve cuántas rehizo. */
  refresh(): Promise<number>;
}

export interface RefreshResult {
  readonly refreshed: boolean;
}

/**
 * Rehace las vistas solo si su huella cambió desde la última pasada buena (la huella se guarda en
 * `sweep_runs` como `configHash`). La duración y el resultado van a Salud (D171).
 */
export const refreshReadModels =
  (deps: { models: ReadModels; sweeps: SweepRecorder }) =>
  async (options: { force?: boolean } = {}): Promise<RefreshResult> => {
    const fingerprint = await deps.models.fingerprint();
    if (!options.force && (await deps.sweeps.lastConfigHash(REFRESH_JOB)) === fingerprint) {
      return { refreshed: false };
    }
    await deps.sweeps.started(REFRESH_JOB);
    let views: number;
    try {
      views = await deps.models.refresh();
    } catch (error) {
      await deps.sweeps.failed(REFRESH_JOB, error instanceof Error ? error.message : String(error));
      throw error;
    }
    await deps.sweeps.succeeded(REFRESH_JOB, { processed: views, configHash: fingerprint });
    return { refreshed: true };
  };
