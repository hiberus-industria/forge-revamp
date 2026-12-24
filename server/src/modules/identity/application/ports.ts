import type { Result } from "../../../shared/kernel/index.ts";
import type { Device, DeviceId, DeviceOs, DeviceStatus, ResyncRequest } from "../domain/device.ts";
import type { Person, PersonId, VerifiedIdentity } from "../domain/person.ts";
import type { ResyncDeviceRow, ResyncRequestRecord } from "../domain/resync.ts";
import type { TrackerAccount } from "../domain/tracker-account.ts";

export type TokenError =
  /** El token no vale: firma, emisor, audiencia, caducidad o claims. */
  | { readonly kind: "invalid_token" }
  /** No se puede comprobar: el proveedor no entrega sus claves. Del token no se sabe nada (D216). */
  | { readonly kind: "provider_unavailable"; readonly reason: string };

/** Verifica un token de acceso y devuelve la identidad. Lo implementa la ACL del proveedor. */
export interface IdentityProvider {
  verify(token: string): Promise<Result<VerifiedIdentity, TokenError>>;
}

export interface NewPerson {
  readonly id: PersonId;
  readonly subject: string;
  readonly email: string;
  readonly name: string;
  readonly createdAt: Date;
}

export interface PersonRepository {
  findBySubject(subject: string): Promise<Person | null>;
  exists(id: PersonId): Promise<boolean>;
  /** Alta idempotente por `subject`: si ya existe (dos primeras peticiones a la vez), actualiza el perfil. */
  upsert(person: NewPerson): Promise<Person>;
  updateProfile(id: PersonId, profile: { email: string; name: string }): Promise<Person>;
  /** Marca los pasos guardados de Primeros pasos (D169); la primera fecha se conserva. */
  markOnboarding(
    id: PersonId,
    marks: { intro: boolean; dismissed: boolean; at: Date },
  ): Promise<Person>;
}

export interface NewDevice {
  readonly id: DeviceId;
  readonly personId: PersonId;
  readonly label: string;
  readonly os: DeviceOs;
  readonly arch: string;
  readonly machineHash: string;
  readonly createdAt: Date;
}

export interface DeviceWithStatus {
  readonly device: Device;
  readonly status: DeviceStatus | null;
}

/** Un dispositivo del equipo con el nombre de su persona (Salud, D105). */
export interface TeamDevice extends DeviceWithStatus {
  readonly personName: string;
}

export interface StoredResync {
  readonly request: ResyncRequestRecord;
  readonly requestedByName: string;
  readonly devices: readonly ResyncDeviceRow[];
}

export interface DeviceRepository {
  findById(id: DeviceId): Promise<Device | null>;
  findActiveByMachine(personId: PersonId, machineHash: string): Promise<Device | null>;
  /**
   * Alta idempotente por `(persona, máquina)` entre los vivos: si otra petición lo creó a la vez,
   * devuelve ese.
   */
  insertOrGetActive(device: NewDevice): Promise<{ device: Device; created: boolean }>;
  describe(
    id: DeviceId,
    description: { label: string; os: DeviceOs; arch: string },
  ): Promise<Device>;
  revoke(id: DeviceId, at: Date): Promise<void>;
  /** De `ids`, los que son de la persona y no están revocados. */
  activeIdsOf(personId: PersonId, ids: readonly DeviceId[]): Promise<DeviceId[]>;
  listActive(personId: PersonId): Promise<DeviceWithStatus[]>;
  /** Los dispositivos vivos de todas las personas activas (Salud, D105). */
  listAllActive(): Promise<TeamDevice[]>;
  saveStatus(status: DeviceStatus): Promise<void>;
  /** Confirma las relecturas hechas y devuelve (y marca entregadas) las pendientes. */
  syncResyncs(deviceId: DeviceId, done: readonly string[], at: Date): Promise<ResyncRequest[]>;
  /** Guarda una petición de relectura con una fila por dispositivo, en una transacción. */
  createResync(request: ResyncRequestRecord, deviceIds: readonly DeviceId[]): Promise<void>;
  /** Las últimas peticiones, de la más reciente a la más antigua, con sus dispositivos. */
  recentResyncs(limit: number): Promise<StoredResync[]>;
}

/** Clave personal del gestor de tareas ya cifrada (el anillo vive en el adaptador). */
export interface StoredTrackerKey {
  readonly personId: PersonId;
  readonly login: string;
  readonly last4: string;
  readonly invalidAt: Date | null;
  readonly updatedAt: Date;
}

/** Una clave válida descifrada, para leer del gestor como esa persona (D18, D52). */
export interface UsableTrackerKey {
  readonly personId: PersonId;
  readonly trackerUserId: number | null;
  readonly secret: string;
}

export interface TrackerKeyRepository {
  find(personId: PersonId): Promise<StoredTrackerKey | null>;
  /** Guarda (o sustituye) la clave, la marca válida y fija la cuenta de la persona, en una transacción. */
  save(input: {
    personId: PersonId;
    secret: string;
    login: string;
    last4: string;
    trackerUserId: number;
    at: Date;
  }): Promise<void>;
  delete(personId: PersonId): Promise<boolean>;
  markInvalid(personId: PersonId, at: Date): Promise<void>;
  /** Las claves no marcadas como inválidas de personas activas; las que no se descifran se saltan. */
  usable(): Promise<UsableTrackerKey[]>;
  /** Cuenta del gestor de cada persona (`trackerUserId → persona`). */
  personsByTrackerUser(): Promise<Map<number, PersonId>>;
  trackerUserOf(personId: PersonId): Promise<number | null>;
  personWithTrackerUser(userId: number): Promise<PersonId | null>;
  /**
   * Vuelve a cifrar con la versión activa del anillo las claves guardadas con otra, también las
   * inválidas y las de personas de baja (D219). Las que no se descifran se quedan como están.
   */
  reseal(): Promise<ResealedKeys>;
}

export interface ResealedKeys {
  readonly resealed: number;
  readonly unreadable: number;
  /** Cuántas claves quedan guardadas con cada versión del anillo, al terminar. */
  readonly byVersion: Readonly<Record<string, number>>;
}

export type TrackerVerifyError =
  /** El gestor rechaza la clave (401). */
  { readonly kind: "invalid_key" } | { readonly kind: "unavailable"; readonly reason: string };

/** Comprueba una clave en el gestor de tareas (ACL `integrations/redmine`). */
export interface TrackerAccounts {
  whoAmI(secret: string): Promise<Result<TrackerAccount, TrackerVerifyError>>;
}

/** Si la persona tiene horas enviadas al gestor (D120); lo responde timesheets desde P2.4a2. */
export type HasSentEntries = (personId: PersonId) => Promise<boolean>;
