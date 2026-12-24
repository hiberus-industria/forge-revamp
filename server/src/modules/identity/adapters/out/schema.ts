import { sql } from "drizzle-orm";
import {
  check,
  customType,
  date,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { identitySchema } from "../../../../shared/db/schemas.ts";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
const tz = { withTimezone: true } as const;

export const persons = identitySchema.table("persons", {
  id: uuid("id").primaryKey(),
  keycloakSub: text("keycloak_sub").notNull().unique(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  redmineUserId: integer("redmine_user_id").unique(),
  /** Primeros pasos (D169): leyó «Antes de empezar» y pulsó «Terminar más tarde». */
  onboardingIntroAt: timestamp("onboarding_intro_at", tz),
  onboardingDismissedAt: timestamp("onboarding_dismissed_at", tz),
  createdAt: timestamp("created_at", tz).notNull(),
  deactivatedAt: timestamp("deactivated_at", tz),
});

export const devices = identitySchema.table(
  "devices",
  {
    id: uuid("id").primaryKey(),
    personId: uuid("person_id")
      .notNull()
      .references(() => persons.id),
    label: text("label").notNull(),
    os: text("os").notNull(),
    arch: text("arch").notNull(),
    /** sha256 del id de máquina del SO; nunca el id en claro (D123). */
    machineHash: text("machine_hash").notNull(),
    createdAt: timestamp("created_at", tz).notNull(),
    revokedAt: timestamp("revoked_at", tz),
  },
  (t) => [
    // Un solo dispositivo vivo por máquina y persona; uno revocado no se reactiva y no impide
    // registrar otro en la misma máquina (D123).
    uniqueIndex("devices_person_machine_active_key")
      .on(t.personId, t.machineHash)
      .where(sql`${t.revokedAt} IS NULL`),
    check("devices_os_check", sql`${t.os} IN ('darwin', 'linux', 'windows', 'wsl')`),
  ],
);

/** Último heartbeat de cada dispositivo (D104, D123). */
export const deviceStatus = identitySchema.table("device_status", {
  deviceId: uuid("device_id")
    .primaryKey()
    .references(() => devices.id),
  at: timestamp("at", tz).notNull(),
  cliVersion: text("cli_version").notNull(),
  collectors: jsonb("collectors").notNull().default([]),
  discardedChannels: jsonb("discarded_channels").notNull().default([]),
  /** Usos rechazados en 30 días `[{toolKind, reason, count}]` (D218); nulo con un CLI anterior. */
  rejected: jsonb("rejected"),
  doctor: jsonb("doctor"),
  /** Recuperación del mes `{since, doneAt}` (D168); nulo con un CLI anterior. */
  backfill: jsonb("backfill"),
});

/** Relectura pedida por un manager (D104). */
export const resyncRequests = identitySchema.table("resync_requests", {
  id: uuid("id").primaryKey(),
  toolKind: text("tool_kind").notNull(),
  toolVersion: text("tool_version"),
  since: date("since", { mode: "string" }).notNull(),
  minCliVersion: text("min_cli_version").notNull(),
  reason: text("reason").notNull(),
  requestedBy: uuid("requested_by")
    .notNull()
    .references(() => persons.id),
  requestedAt: timestamp("requested_at", tz).notNull(),
});

export const resyncRequestDevices = identitySchema.table(
  "resync_request_devices",
  {
    requestId: uuid("request_id")
      .notNull()
      .references(() => resyncRequests.id),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => devices.id),
    deliveredAt: timestamp("delivered_at", tz),
    doneAt: timestamp("done_at", tz),
  },
  (t) => [primaryKey({ columns: [t.requestId, t.deviceId] })],
);

/** Credenciales de terceros cifradas con AES-256-GCM y la versión de la clave del anillo (10 § Seguridad). */
export const credentials = identitySchema.table(
  "credentials",
  {
    personId: uuid("person_id")
      .notNull()
      .references(() => persons.id),
    system: text("system").notNull(),
    secretCiphertext: bytea("secret_ciphertext").notNull(),
    keyVersion: text("key_version").notNull(),
    externalLogin: text("external_login").notNull(),
    last4: text("last4").notNull(),
    invalidAt: timestamp("invalid_at", tz),
    updatedAt: timestamp("updated_at", tz).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.personId, t.system] }),
    check("credentials_system_check", sql`${t.system} IN ('redmine')`),
  ],
);
