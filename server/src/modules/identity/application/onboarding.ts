import type { Clock } from "../../../shared/kernel/index.ts";
import { type Onboarding, onboarding } from "../domain/onboarding.ts";
import type { Person, PersonId } from "../domain/person.ts";
import type { DeviceRepository, PersonRepository } from "./ports.ts";

/** Lo que la persona marca en Primeros pasos (D169). */
export interface OnboardingMarks {
  readonly intro: boolean;
  readonly dismissed: boolean;
}

export interface OnboardingProgress {
  /** El estado de los cuatro pasos para `GET /me`. */
  of(person: Person): Promise<Onboarding>;
  mark(person: Person, marks: OnboardingMarks): Promise<Onboarding>;
}

export const onboardingProgress = (deps: {
  devices: DeviceRepository;
  persons: PersonRepository;
  /** Hay una clave de Redmine válida (sin gestor configurado, sí). */
  trackerKeyValid: (personId: PersonId) => Promise<boolean>;
  clock: Clock;
}): OnboardingProgress => {
  const of = async (person: Person): Promise<Onboarding> => {
    const [list, trackerKeyValid] = await Promise.all([
      deps.devices.listActive(person.id),
      deps.trackerKeyValid(person.id),
    ]);
    return onboarding({
      introAt: person.onboardingIntroAt,
      dismissedAt: person.onboardingDismissedAt,
      statuses: list.map((d) => d.status),
      trackerKeyValid,
    });
  };
  return {
    of,
    async mark(person, marks) {
      const updated = await deps.persons.markOnboarding(person.id, {
        ...marks,
        at: deps.clock.now(),
      });
      return of(updated);
    },
  };
};
