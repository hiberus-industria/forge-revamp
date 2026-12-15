import type { DeviceStatus } from "./device.ts";

/**
 * Los cuatro pasos de Primeros pasos (09 § Primeros pasos, D168, D169). Se deducen de lo que ya
 * hay; solo «Antes de empezar» y «Terminar más tarde» se guardan en la persona.
 */
export interface OnboardingSteps {
  /** «Antes de empezar»: leído, o ya hay un dispositivo conectado (instalar implica haberlo visto). */
  readonly intro: boolean;
  /** «Instala Forge»: algún dispositivo vivo ha enviado heartbeat. */
  readonly install: boolean;
  /** «Conecta Redmine»: hay una clave válida, se diera en `forge setup` o en la SPA. */
  readonly redmine: boolean;
  /** «Tu mes»: algún dispositivo vivo terminó la recuperación del mes (D168). */
  readonly month: boolean;
}

export interface Onboarding {
  readonly steps: OnboardingSteps;
  /** Pasos sin hacer, para el recordatorio de Tu trabajo. */
  readonly pending: number;
  /** Pulsó «Terminar más tarde»: no se vuelve a abrir sola. */
  readonly dismissed: boolean;
}

export const onboarding = (input: {
  readonly introAt: Date | null;
  readonly dismissedAt: Date | null;
  /** Último heartbeat de cada dispositivo vivo (nulo si aún no ha enviado ninguno). */
  readonly statuses: readonly (DeviceStatus | null)[];
  readonly trackerKeyValid: boolean;
}): Onboarding => {
  const install = input.statuses.some((s) => s !== null);
  const steps: OnboardingSteps = {
    intro: input.introAt !== null || install,
    install,
    redmine: input.trackerKeyValid,
    month: input.statuses.some((s) => s?.backfill?.doneAt != null),
  };
  return {
    steps,
    pending: Object.values(steps).filter((done) => !done).length,
    dismissed: input.dismissedAt !== null,
  };
};
