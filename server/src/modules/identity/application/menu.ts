import type { Clock } from "../../../shared/kernel/index.ts";
import { needsAttention } from "../domain/device.ts";
import type { CurrentPerson } from "./authenticate.ts";
import type { DeviceRepository, DeviceWithStatus } from "./ports.ts";

/**
 * Contadores del menú (D95). Cada paquete rellena los suyos: P2.1a cuenta los dispositivos, P2.1b
 * los modelos por decidir, P2.3a los proyectos sin cliente, P2.4a1 los días sin confirmar y P2.4a2
 * la clave de Redmine que falta o no vale; los trabajos y barridos de Salud (P2.4d) valen 0.
 */
export interface MenuCounters {
  readonly timesheet: number;
  readonly settings: number;
  /** Solo para managers. */
  readonly catalog?: number;
  /** Solo para managers. */
  readonly health?: number;
}

export type MenuCountersOf = (current: CurrentPerson) => Promise<MenuCounters>;

const countAttention = (list: readonly DeviceWithStatus[], now: Date): number =>
  list.filter(({ device, status }) => needsAttention(device, status, now)).length;

/** Días pasados con actividad sin confirmar en «Horas» (P2.4a1). */
export type UnconfirmedDays = (personId: CurrentPerson["person"]["id"]) => Promise<number>;

/** Lo que hay por decidir en Catálogo (modelos sin identificar, P2.1b; proyectos sin cliente, P2.3a). */
export type CatalogPending = () => Promise<number>;

export const menuCounters =
  (deps: {
    repository: DeviceRepository;
    clock: Clock;
    catalogPending: CatalogPending;
    unconfirmedDays: UnconfirmedDays;
    /** Sin clave de Redmine o con la clave inválida (401): Ajustes cuenta uno más (09 § Yo). */
    trackerKeyMissing: (personId: CurrentPerson["person"]["id"]) => Promise<boolean>;
  }): MenuCountersOf =>
  async ({ person, roles }) => {
    const now = deps.clock.now();
    const settings =
      countAttention(await deps.repository.listActive(person.id), now) +
      ((await deps.trackerKeyMissing(person.id)) ? 1 : 0);
    const timesheet = await deps.unconfirmedDays(person.id);
    if (!roles.includes("manager")) return { timesheet, settings };
    const health = countAttention(await deps.repository.listAllActive(), now);
    return { timesheet, settings, catalog: await deps.catalogPending(), health };
  };
