import type { components } from "../api/schema.gen.ts";
import type { DayBar } from "../components/day-bars.tsx";
import { type CivilDate, formatMinutes, type IsoDay, isoDay, monthName } from "../locale.ts";
import type { Device } from "./settings-model.ts";

export type Onboarding = components["schemas"]["Onboarding"];
export type OnboardingSteps = Onboarding["steps"];
export type TimesheetDaySummary = components["schemas"]["TimesheetDaySummary"];

/** Los cuatro pasos, en su orden real (visual-direction § Primeros pasos). */
export const STEPS = [
  { key: "intro", label: "Antes de empezar" },
  { key: "install", label: "Instala Forge" },
  { key: "redmine", label: "Conecta Redmine" },
  { key: "month", label: "Tu mes" },
] as const satisfies readonly { key: keyof OnboardingSteps; label: string }[];

export type StepNumber = 1 | 2 | 3 | 4;

/**
 * El paso en el que se abre: el primero sin hacer. «Conecta Redmine» se puede posponer, así que
 * con la instalación hecha y la clave pendiente se abre en ella; con todo hecho, en «Tu mes».
 */
export const firstPending = (steps: OnboardingSteps): StepNumber => {
  const index = STEPS.findIndex((s) => !steps[s.key]);
  return index < 0 ? 4 : ((index + 1) as StepNumber);
};

/**
 * Hasta dónde se puede ir: un paso futuro está bloqueado mientras falte el anterior, salvo
 * «Conecta Redmine», que se puede dejar para más tarde.
 */
export const reachable = (steps: OnboardingSteps, visited: StepNumber): StepNumber => {
  const byData: StepNumber = !steps.intro ? 1 : !steps.install ? 2 : 4;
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

/**
 * Estado de la recuperación del mes (D168): `waiting` sin ningún dispositivo con heartbeat;
 * `running` si alguno la está haciendo; `done` cuando el servidor la da por terminada; `unknown`
 * si los dispositivos tienen un CLI anterior a D168 y no informan de ella.
 */
export type MonthState = "waiting" | "running" | "done" | "unknown";

export const monthState = (done: boolean, devices: readonly Device[]): MonthState => {
  if (done) return "done";
  const connected = connectedDevices(devices);
  if (connected.length === 0) return "waiting";
  return connected.some((d) => d.status?.backfill) ? "running" : "unknown";
};

/** Días del mes con actividad: los que se imputaron solos y los que tienen algo «Sin tarea». */
export const monthSummary = (
  days: readonly TimesheetDaySummary[],
): { active: number; resolved: number; unresolved: number; firstDay: IsoDay | null } => {
  const active = days.filter((d) => d.uses > 0);
  const unresolved = active.filter((d) => d.unresolved > 0).length;
  return {
    active: active.length,
    resolved: active.length - unresolved,
    unresolved,
    firstDay: active[0]?.day ?? null,
  };
};

const days = (n: number): string => (n === 1 ? "1 día" : `${n} días`);

/** Entradilla de «Tu mes» al acabar la recuperación. */
export const monthDoneLead = (summary: ReturnType<typeof monthSummary>): string => {
  if (summary.active === 0)
    return "No hay uso de IA este mes en tus dispositivos. Lo que hagas desde hoy aparecerá en Horas.";
  const solved = summary.resolved === 1 ? "se imputó solo" : "se imputaron solos";
  if (summary.unresolved === 0) return `${capital(days(summary.resolved))} ${solved}.`;
  const pending = `En ${days(summary.unresolved)} hay consumos sin tarea: te los pediremos en Horas.`;
  return summary.resolved === 0
    ? pending
    : `${capital(days(summary.resolved))} ${solved}. ${pending}`;
};

/** Titular y entradilla de «Tu mes». Con el mes sin leer (`null`) no dice qué hubo en él (D220). */
export const monthTexts = (
  state: MonthState,
  summary: ReturnType<typeof monthSummary> | null,
): { title: string; lead: string } => {
  if (state !== "done") {
    return {
      title: "Recuperando tu mes",
      lead: "Leyendo lo que tus herramientas guardaron este mes.",
    };
  }
  return summary
    ? { title: "Tu mes, listo para revisar", lead: monthDoneLead(summary) }
    : { title: "Tu mes", lead: "" };
};

const capital = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** El mes de «Tu mes»: un día por columna con sus horas sugeridas, rayado (aún sin confirmar). */
export const monthStrip = (today: CivilDate, list: readonly TimesheetDaySummary[]): DayBar[] => {
  const length = new Date(Date.UTC(today.year, today.month, 0)).getUTCDate();
  const byDay = new Map(list.map((d) => [d.day, d]));
  const max = Math.max(1, ...list.map((d) => d.minutes));
  const month = monthName(today.month);
  return Array.from({ length }, (_, i): DayBar => {
    const n = i + 1;
    const summary = byDay.get(isoDay({ ...today, day: n }));
    const used = n <= today.day && summary !== undefined && summary.uses > 0;
    return {
      n,
      today: n === today.day,
      fill: used ? "hatch" : "none",
      height: used ? summary.minutes / max : 0,
      label: `${n} de ${month}${used ? `: ${formatMinutes(summary.minutes)}` : ""}`,
    };
  });
};

export const monthTitle = (today: CivilDate): string => capital(monthName(today.month));

/** Recordatorio de Tu trabajo (EmptyStates: «Tu trabajo, con los primeros pasos sin terminar»). */
export const reminder = (onboarding: Onboarding): { message: string; why: string } | null => {
  const { pending, steps } = onboarding;
  if (pending === 0) return null;
  const message =
    pending === 1
      ? "Te falta 1 de los 4 primeros pasos."
      : `Te faltan ${pending} de los 4 primeros pasos.`;
  const why = !steps.install
    ? "Sin Forge en ningún dispositivo, tu mes seguirá en blanco."
    : !steps.redmine
      ? "Sin tu clave de Redmine, las horas que confirmes quedan pendientes de envío."
      : !steps.month
        ? "Forge aún no ha terminado de recuperar tu mes."
        : "Te queda leer qué recoge Forge y qué no lee nunca.";
  return { message, why };
};
