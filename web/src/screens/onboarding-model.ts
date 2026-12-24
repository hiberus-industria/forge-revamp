import type { components } from "../api/schema.gen.ts";
import type { Device } from "./settings-model.ts";

export type Onboarding = components["schemas"]["Onboarding"];
export type OnboardingSteps = Onboarding["steps"];

/** Los tres pasos, en su orden real (visual-direction § Primeros pasos). */
export const STEPS = [
  { key: "intro", label: "Antes de empezar" },
  { key: "install", label: "Instala Forge" },
  { key: "redmine", label: "Conecta Redmine" },
] as const satisfies readonly { key: keyof OnboardingSteps; label: string }[];

export type StepNumber = 1 | 2 | 3;

/**
 * El paso en el que se abre: el primero sin hacer; con todo hecho, el último.
 */
export const firstPending = (steps: OnboardingSteps): StepNumber => {
  const index = STEPS.findIndex((s) => !steps[s.key]);
  return index < 0 ? 3 : ((index + 1) as StepNumber);
};

/** Hasta dónde se puede ir: un paso futuro está bloqueado mientras falte el anterior. */
export const reachable = (steps: OnboardingSteps, visited: StepNumber): StepNumber => {
  const byData: StepNumber = !steps.intro ? 1 : !steps.install ? 2 : 3;
  return Math.max(byData, visited) as StepNumber;
};

/** Dispositivos que ya enviaron su primera señal, el más reciente primero. */
export const connectedDevices = (devices: readonly Device[]): Device[] =>
  devices
    .filter((d) => d.status !== null)
    .sort((a, b) => (b.status?.at ?? "").localeCompare(a.status?.at ?? ""));

/** «MacBook Pro de trabajo conectado.» / «MacBook y portátil de casa conectados.» */
export const connectedText = (devices: readonly Device[]): string => {
  const labels = devices.map((d) => d.label);
  if (labels.length === 0) return "Ningún dispositivo conectado todavía.";
  if (labels.length === 1) return `${labels[0]} conectado.`;
  return `${labels.slice(0, -1).join(", ")} y ${labels.at(-1)} conectados.`;
};

/** Recordatorio de Tu trabajo (EmptyStates: «Tu trabajo, con los primeros pasos sin terminar»). */
export const reminder = (onboarding: Onboarding): { message: string; why: string } | null => {
  const { pending, steps } = onboarding;
  if (pending === 0) return null;
  const message =
    pending === 1
      ? "Te falta 1 de los 3 primeros pasos."
      : `Te faltan ${pending} de los 3 primeros pasos.`;
  const why = !steps.install
    ? "Sin Forge en ningún dispositivo, tu mes seguirá en blanco."
    : !steps.redmine
      ? "Sin tu clave de Redmine, las horas que confirmes quedan pendientes de envío."
      : "Te queda leer qué recoge Forge y qué no lee nunca.";
  return { message, why };
};
