import { Hono } from "hono";
import { z } from "zod";
import { parseJsonBody } from "../../../../shared/http/body.ts";
import { PROBLEM_TYPES, problem } from "../../../../shared/http/problem.ts";
import { parseId } from "../../../../shared/kernel/index.ts";
import type { Devices, DeviceView } from "../../application/devices.ts";
import type { DeviceWithStatus } from "../../application/ports.ts";
import type { DeviceId } from "../../domain/device.ts";
import type { AuthenticatedEnv } from "./http.ts";

/** `collectors` y `doctor` del heartbeat ≤ 64 KB (10 § Seguridad). */
const MAX_STATUS_BYTES = 64 * 1024;

const deviceId = z.uuid().transform((v) => v.toLowerCase() as DeviceId);
const timestamp = z.iso.datetime({ offset: true });
const text = (max: number) => z.string().trim().min(1).max(max);

const registration = z.object({
  deviceId: deviceId.nullish().transform((v) => v ?? null),
  label: text(200),
  os: z.enum(["darwin", "linux", "windows", "wsl"]),
  arch: text(50),
  machineHash: z.string().regex(/^[0-9a-f]{64}$/, "sha256 en hex (minúsculas)"),
});

const collector = z.object({
  toolKind: z.string().regex(/^[a-z][a-z0-9_]*$/),
  detected: z.boolean(),
  harnessVersion: text(100).nullable(),
  testedRange: z.object({ min: text(100).nullable(), max: text(100).nullable() }).nullable(),
  state: z.enum(["ok", "untested", "paused"]),
  reason: text(500).nullable(),
  since: timestamp.nullable(),
  malformed: z.record(z.string().max(100), z.number().int().nonnegative()),
  lastEventAt: timestamp.nullable(),
});

const heartbeat = z.object({
  deviceId,
  cliVersion: text(50),
  collectors: z.array(collector).max(50),
  discardedChannels: z
    .array(
      z.object({
        toolKind: z.string().regex(/^[a-z][a-z0-9_]*$/),
        providerRaw: text(200),
        count: z.number().int().nonnegative(),
      }),
    )
    .max(200),
  // Opcional: los CLI anteriores a D218 no lo mandan.
  rejected: z
    .array(
      z.object({
        toolKind: z.string().regex(/^[a-z][a-z0-9_]*$/),
        reason: z
          .string()
          .max(50)
          .regex(/^[a-z][a-z0-9_]*$/),
        count: z.number().int().positive(),
      }),
    )
    .max(200)
    .nullish()
    .transform((v) => v ?? null),
  doctor: z.record(z.string(), z.unknown()).nullable(),
  resyncDone: z.array(z.uuid()).max(100).default([]),
  // Opcional: los CLI anteriores a D168 no lo mandan.
  backfill: z
    .object({ since: z.iso.date(), doneAt: timestamp.nullable() })
    .nullish()
    .transform((v) => v ?? null),
});

const deviceView = ({ device, status, connection }: DeviceWithStatus & Partial<DeviceView>) => ({
  id: device.id,
  label: device.label,
  os: device.os,
  arch: device.arch,
  createdAt: device.createdAt.toISOString(),
  status: status && {
    at: status.at.toISOString(),
    cliVersion: status.cliVersion,
    collectors: status.collectors,
    discardedChannels: status.discardedChannels,
    backfill: status.backfill,
  },
  // Un dispositivo recién registrado aún no tiene señal: cuenta desde su alta (D172).
  connection: connection ?? "online",
});

const invalid = (c: Parameters<typeof problem>[0], issues: readonly string[]) =>
  problem(c, 400, "Petición no válida", issues.join("; "));

const forbidden = (c: Parameters<typeof problem>[0]) =>
  problem(
    c,
    403,
    "Dispositivo no autorizado",
    "El dispositivo no es tuyo o está revocado.",
    PROBLEM_TYPES.deviceNotAllowed,
  );

/** `POST /v1/devices` y `POST /v1/devices/heartbeat` (los usa el CLI). */
export const deviceRoutes = (devices: Devices): Hono<AuthenticatedEnv> =>
  new Hono<AuthenticatedEnv>()
    .post("/", async (c) => {
      const body = await parseJsonBody(c, registration);
      if (!body.ok) return invalid(c, body.error.issues);
      const { device, created } = await devices.register(c.var.current.person.id, body.value);
      return c.json(deviceView({ device, status: null }), created ? 201 : 200);
    })
    .post("/heartbeat", async (c) => {
      const body = await parseJsonBody(c, heartbeat);
      if (!body.ok) return invalid(c, body.error.issues);
      const { collectors, doctor } = body.value;
      if (JSON.stringify({ collectors, doctor }).length > MAX_STATUS_BYTES) {
        return problem(c, 413, "Heartbeat demasiado grande", "collectors y doctor ≤ 64 KB.");
      }
      const reply = await devices.heartbeat(c.var.current.person.id, body.value);
      if (!reply.ok) return forbidden(c);
      return c.json(reply.value);
    });

/** `GET /v1/me/devices` y `DELETE /v1/me/devices/{id}` (Ajustes › Dispositivos). */
export const myDeviceRoutes = (devices: Devices): Hono<AuthenticatedEnv> =>
  new Hono<AuthenticatedEnv>()
    .get("/", async (c) => {
      const list = await devices.list(c.var.current.person.id);
      return c.json({ items: list.map(deviceView) });
    })
    .delete("/:id", async (c) => {
      const id = parseId<"Device">(c.req.param("id"));
      const revoked = id ? await devices.revoke(c.var.current.person.id, id) : null;
      if (!revoked?.ok) return problem(c, 404, "No encontrado", "No tienes ese dispositivo.");
      return c.body(null, 204);
    });
