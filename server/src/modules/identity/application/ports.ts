import type { Result } from "../../../shared/kernel/index.ts";
import type { Device, DeviceId, DeviceOs, DeviceStatus, ResyncRequest } from "../domain/device.ts";
import type { Person, PersonId, VerifiedIdentity } from "../domain/person.ts";

/** Verifica un token de acceso y devuelve la identidad. Lo implementa la ACL del proveedor. */
export interface IdentityProvider {
  verify(token: string): Promise<Result<VerifiedIdentity, "invalid_token">>;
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
  listAllActive(): Promise<DeviceWithStatus[]>;
  saveStatus(status: DeviceStatus): Promise<void>;
  /** Confirma las relecturas hechas y devuelve (y marca entregadas) las pendientes. */
  syncResyncs(deviceId: DeviceId, done: readonly string[], at: Date): Promise<ResyncRequest[]>;
}
