import type { Clock } from "../../../shared/kernel/index.ts";
import { needsAttention } from "../domain/device.ts";
import type { CurrentPerson } from "./authenticate.ts";
import type { DeviceRepository, DeviceWithStatus } from "./ports.ts";

/**
 * Contadores del menú (D95). Cada paquete rellena los suyos: P2.1a cuenta los dispositivos; los
 * días sin confirmar (P2.4a1), lo que hay por decidir en Catálogo (P2.3a), la clave de Redmine
 * (P2.4a2) y los trabajos y barridos de Salud (P2.4d) valen 0 hasta entonces.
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

export const menuCounters =
  (deps: { repository: DeviceRepository; clock: Clock }): MenuCountersOf =>
  async ({ person, roles }) => {
    const now = deps.clock.now();
    const settings = countAttention(await deps.repository.listActive(person.id), now);
    if (!roles.includes("manager")) return { timesheet: 0, settings };
    const health = countAttention(await deps.repository.listAllActive(), now);
    return { timesheet: 0, settings, catalog: 0, health };
  };
