// API pública del módulo identity: lo único que pueden importar otros módulos y main/.
import type { AuditRecorder } from "../../shared/audit/index.ts";
import type { KeyRing } from "../../shared/crypto/key-ring.ts";
import type { Database } from "../../shared/db/client.ts";
import type { Clock, WorkCalendar } from "../../shared/kernel/index.ts";
import { postgresDeviceRepository } from "./adapters/out/postgres-device-repository.ts";
import { postgresPersonRepository } from "./adapters/out/postgres-person-repository.ts";
import { postgresTrackerKeyRepository } from "./adapters/out/postgres-tracker-key-repository.ts";
import { type Authenticate, authenticate } from "./application/authenticate.ts";
import { type Devices, devices } from "./application/devices.ts";
import {
  type CatalogPending,
  type MenuCountersOf,
  menuCounters,
  type UnconfirmedDays,
} from "./application/menu.ts";
import { type OnboardingProgress, onboardingProgress } from "./application/onboarding.ts";
import type {
  HasSentEntries,
  IdentityProvider,
  ResealedKeys,
  TrackerAccounts,
  UsableTrackerKey,
} from "./application/ports.ts";
import { type TeamHealthService, teamHealth } from "./application/team-health.ts";
import { type TrackerKeys, trackerKeys } from "./application/tracker-key.ts";
import type { PersonId } from "./domain/person.ts";

export { deviceRoutes, myDeviceRoutes } from "./adapters/in/devices-http.ts";
export {
  type AuthenticatedEnv,
  meRoutes,
  requireManager,
  requirePerson,
} from "./adapters/in/http.ts";
export { resyncRoutes, resyncView } from "./adapters/in/resync-http.ts";
export { trackerKeyRoutes } from "./adapters/in/tracker-key-http.ts";
export type {
  Authenticate,
  AuthenticationError,
  CurrentPerson,
} from "./application/authenticate.ts";
export type { Devices } from "./application/devices.ts";
export type {
  CatalogPending,
  MenuCounters,
  MenuCountersOf,
  UnconfirmedDays,
} from "./application/menu.ts";
export type {
  IdentityProvider,
  ResealedKeys,
  TokenError,
  TrackerAccounts,
  TrackerVerifyError,
  UsableTrackerKey,
} from "./application/ports.ts";
export type {
  DeviceProblem,
  HarnessVersion,
  ResyncProgress,
  TeamHealth,
  TeamHealthService,
} from "./application/team-health.ts";
export type { TrackerKeys } from "./application/tracker-key.ts";
export type { DeviceId } from "./domain/device.ts";
export type { Person, PersonId, Role, VerifiedIdentity } from "./domain/person.ts";
export type { TrackerAccount } from "./domain/tracker-account.ts";

/**
 * Claves personales del gestor de tareas para leer como cada persona (D18, D52): lo que necesita
 * `catalog.syncRedmine` en el worker, sin el resto de identity.
 */
export interface TrackerKeyStore {
  usable(): Promise<UsableTrackerKey[]>;
  /** 401 del gestor: no se vuelve a usar hasta que la persona guarde otra (04 § Redmine). */
  markInvalid(personId: PersonId): Promise<void>;
  personsByTrackerUser(): Promise<Map<number, PersonId>>;
  /** La clave válida de una persona (para enviar sus horas, P2.4a2); nula si no tiene. */
  keyOf(personId: PersonId): Promise<string | null>;
  /** Pasa a la versión activa del anillo las claves guardadas con otra (D219). */
  reseal(): Promise<ResealedKeys>;
}

export const createTrackerKeyStore = (deps: {
  db: Database;
  ring: KeyRing;
  clock: Clock;
  /** Una clave que no se descifra (anillo sin su versión): se avisa y se salta. */
  onUnreadable: (personId: PersonId, reason: string) => void;
}): TrackerKeyStore => {
  const repository = postgresTrackerKeyRepository(deps.db, deps.ring, deps.onUnreadable);
  return {
    usable: () => repository.usable(),
    markInvalid: (personId) => repository.markInvalid(personId, deps.clock.now()),
    personsByTrackerUser: () => repository.personsByTrackerUser(),
    keyOf: async (personId) =>
      (await repository.usable()).find((k) => k.personId === personId)?.secret ?? null,
    reseal: () => repository.reseal(),
  };
};

export interface IdentityModule {
  readonly authenticate: Authenticate;
  readonly devices: Devices;
  readonly menuCounters: MenuCountersOf;
  /** Versiones, dispositivos y relecturas del equipo (Salud, D105). */
  readonly team: TeamHealthService;
  /** Primeros pasos (D168, D169). */
  readonly onboarding: OnboardingProgress;
  /** Clave personal de Redmine; nula si el servidor no tiene gestor o anillo de claves. */
  readonly trackerKeys: TrackerKeys | null;
  /** Si existe una persona (para el `personId` de los dashboards de un manager, D92). */
  personExists(id: PersonId): Promise<boolean>;
}

export const createIdentityModule = (deps: {
  db: Database;
  identityProvider: IdentityProvider;
  audit: AuditRecorder;
  clock: Clock;
  /** Calendario laboral: «Sin conexión» cuenta días laborables (D172). */
  calendar: WorkCalendar;
  /** Versión mínima del CLI que publica el heartbeat (`FORGE_MIN_CLI_VERSION`). */
  minCliVersion: string;
  /** Salud: retención y herramientas que se pueden releer (configuración del servidor). */
  harnesses?: {
    retentionDays: (toolKind: string) => number | null;
    notRereadable: ReadonlySet<string>;
    known: readonly string[];
  };
  /** Trabajos fallidos y barridos atrasados (reporting, D171); sin ella, 0. */
  serverProblems?: () => Promise<number>;
  /** Cosas por decidir en Catálogo (las cuenta pricing); sin ella, 0. */
  catalogPending?: CatalogPending;
  /** Días sin confirmar en «Horas» (los cuenta timesheets); sin ella, 0. */
  unconfirmedDays?: UnconfirmedDays;
  /** Gestor de tareas (Redmine) y anillo de claves; sin ellos no se guardan claves. */
  tracker?: {
    ring: KeyRing;
    accounts: TrackerAccounts;
    /** Sin ella, ninguna persona tiene horas enviadas. */
    hasSentEntries?: HasSentEntries;
    /** Último envío de horas de la persona (timesheets); sin ella, nulo. */
    lastExportAt?: (personId: PersonId) => Promise<Date | null>;
    onSaved?: (personId: PersonId) => void;
    onUnreadable?: (personId: PersonId, reason: string) => void;
  };
}): IdentityModule => {
  const deviceRepository = postgresDeviceRepository(deps.db);
  const persons = postgresPersonRepository(deps.db);
  const trackerKeyRepository = deps.tracker
    ? postgresTrackerKeyRepository(
        deps.db,
        deps.tracker.ring,
        deps.tracker.onUnreadable ?? (() => {}),
      )
    : null;
  // Sin gestor configurado, a nadie le falta la clave.
  const trackerKeyValid = async (personId: PersonId): Promise<boolean> => {
    if (!trackerKeyRepository) return true;
    const key = await trackerKeyRepository.find(personId);
    return key !== null && key.invalidAt === null;
  };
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
      calendar: deps.calendar,
      minCliVersion: deps.minCliVersion,
    }),
    team: teamHealth({
      repository: deviceRepository,
      audit: deps.audit,
      clock: deps.clock,
      calendar: deps.calendar,
      minCliVersion: deps.minCliVersion,
      retentionDays: deps.harnesses?.retentionDays ?? (() => null),
      notRereadable: deps.harnesses?.notRereadable ?? new Set(),
      knownTools: deps.harnesses?.known ?? [],
    }),
    menuCounters: menuCounters({
      repository: deviceRepository,
      clock: deps.clock,
      calendar: deps.calendar,
      serverProblems: deps.serverProblems ?? (async () => 0),
      catalogPending: deps.catalogPending ?? (async () => 0),
      unconfirmedDays: deps.unconfirmedDays ?? (async () => 0),
      trackerKeyMissing: async (personId) => !(await trackerKeyValid(personId)),
    }),
    onboarding: onboardingProgress({
      devices: deviceRepository,
      persons,
      trackerKeyValid,
      clock: deps.clock,
    }),
    personExists: (id) => persons.exists(id),
    trackerKeys:
      deps.tracker && trackerKeyRepository
        ? trackerKeys({
            repository: trackerKeyRepository,
            accounts: deps.tracker.accounts,
            hasSentEntries: deps.tracker.hasSentEntries ?? (async () => false),
            lastExportAt: deps.tracker.lastExportAt ?? (async () => null),
            audit: deps.audit,
            clock: deps.clock,
            onSaved: deps.tracker.onSaved ?? (() => {}),
          })
        : null,
  };
};
