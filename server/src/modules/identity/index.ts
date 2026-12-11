// API pública del módulo identity: lo único que pueden importar otros módulos y main/.
import type { AuditRecorder } from "../../shared/audit/index.ts";
import type { Database } from "../../shared/db/client.ts";
import type { Clock } from "../../shared/kernel/index.ts";
import { postgresDeviceRepository } from "./adapters/out/postgres-device-repository.ts";
import { postgresPersonRepository } from "./adapters/out/postgres-person-repository.ts";
import { type Authenticate, authenticate } from "./application/authenticate.ts";
import { type Devices, devices } from "./application/devices.ts";
import { type CatalogPending, type MenuCountersOf, menuCounters } from "./application/menu.ts";
import type { IdentityProvider } from "./application/ports.ts";
import type { PersonId } from "./domain/person.ts";

export { deviceRoutes, myDeviceRoutes } from "./adapters/in/devices-http.ts";
export {
  type AuthenticatedEnv,
  meRoutes,
  requireManager,
  requirePerson,
} from "./adapters/in/http.ts";
export type {
  Authenticate,
  AuthenticationError,
  CurrentPerson,
} from "./application/authenticate.ts";
export type { Devices } from "./application/devices.ts";
export type { CatalogPending, MenuCounters, MenuCountersOf } from "./application/menu.ts";
export type { IdentityProvider } from "./application/ports.ts";
export type { DeviceId } from "./domain/device.ts";
export type { Person, PersonId, Role, VerifiedIdentity } from "./domain/person.ts";

export interface IdentityModule {
  readonly authenticate: Authenticate;
  readonly devices: Devices;
  readonly menuCounters: MenuCountersOf;
  /** Si existe una persona (para el `personId` de los dashboards de un manager, D92). */
  personExists(id: PersonId): Promise<boolean>;
}

export const createIdentityModule = (deps: {
  db: Database;
  identityProvider: IdentityProvider;
  audit: AuditRecorder;
  clock: Clock;
  /** Versión mínima del CLI que publica el heartbeat (`FORGE_MIN_CLI_VERSION`). */
  minCliVersion: string;
  /** Cosas por decidir en Catálogo (las cuenta pricing); sin ella, 0. */
  catalogPending?: CatalogPending;
}): IdentityModule => {
  const deviceRepository = postgresDeviceRepository(deps.db);
  const persons = postgresPersonRepository(deps.db);
  return {
    authenticate: authenticate({
      identityProvider: deps.identityProvider,
      persons,
      clock: deps.clock,
    }),
    devices: devices({
      repository: deviceRepository,
      audit: deps.audit,
      clock: deps.clock,
      minCliVersion: deps.minCliVersion,
    }),
    menuCounters: menuCounters({
      repository: deviceRepository,
      clock: deps.clock,
      catalogPending: deps.catalogPending ?? (async () => 0),
    }),
    personExists: (id) => persons.exists(id),
  };
};
