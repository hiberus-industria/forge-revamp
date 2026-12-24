import { metrics } from "@opentelemetry/api";
import { type Context, Hono } from "hono";
import { z } from "zod";
import {
  type UsageEventV1,
  usageEventV1Schema,
} from "../../../../shared/contracts/usage-event.v1.gen.ts";
import { describeIssues } from "../../../../shared/http/body.ts";
import { readLimitedBody } from "../../../../shared/http/limited-body.ts";
import { PROBLEM_TYPES, problem } from "../../../../shared/http/problem.ts";
import type { RateLimiter } from "../../../../shared/http/rate-limit.ts";
import type { RequestVariables } from "../../../../shared/http/request-context.ts";
import { fromThrowable } from "../../../../shared/kernel/index.ts";
import type { BatchItem, Ingest } from "../../application/ingest.ts";
import type { ChannelRepository } from "../../application/ports.ts";
import type { DeviceId, IncomingUsage, PersonId } from "../../domain/usage-event.ts";

/** Lo que este adaptador necesita de la petición autenticada (lo pone `requirePerson`). */
type Env = { Variables: RequestVariables & { current: { person: { id: PersonId } } } };

/** Límites de la ingesta (10 § Seguridad). */
const MAX_EVENTS = 500;
const LIMITS = { maxRawBytes: 1024 * 1024, maxDecodedBytes: 10 * 1024 * 1024 };
/** Campos ignorados que se registran por lote, como mucho (D112). */
const MAX_IGNORED_REPORTED = 20;

const meter = metrics.getMeter("forge.usage");
const eventsCounter = meter.createCounter("forge.ingest.events", {
  description: "Consumos recibidos en la ingesta, por resultado.",
  unit: "{event}",
});
const ignoredCounter = meter.createCounter("forge.ingest.ignored_fields", {
  description: "Campos desconocidos del contrato ignorados en la ingesta (D112).",
  unit: "{field}",
});

const batchSchema = z.object({ events: z.array(z.unknown()).min(1).max(MAX_EVENTS) });

/** Mayor `integer` de Postgres. */
const MAX_INT4 = 2 ** 31 - 1;
/** Tope de un coste (USD) o de unos créditos: ninguna llamada se acerca, y el importe tiene que caber en `numeric(18,6)`. */
const MAX_REPORTED = 1_000_000;
/** Tope de cada texto: un índice de Postgres no admite filas de más de 2.704 bytes y hay dos textos por fila. */
const MAX_TEXT_BYTES = 1024;

/** Los textos de un valor, también los anidados, con su ruta. */
const textsOf = (value: unknown, path: string[] = []): { path: string[]; text: string }[] =>
  typeof value === "string"
    ? [{ path, text: value }]
    : typeof value === "object" && value !== null
      ? Object.entries(value).flatMap(([key, child]) => textsOf(child, [...path, key]))
      : [];

/**
 * El contrato y, además, lo que Postgres no admite aunque el contrato sí. Sin esto, un solo uso daría
 * un 500 al lote entero, y el equipo lo reenviaría siempre, o entraría con un importe que no cabe en
 * su valoración, y el barrido no valoraría ya ningún uso de nadie. No se limpia: un uso con basura
 * dentro no es de fiar.
 */
const storableEvent = usageEventV1Schema.superRefine((e, ctx) => {
  const reject = (path: string[], message: string) =>
    ctx.addIssue({ code: "custom", path, message });
  for (const { path, text } of textsOf(e)) {
    if (/\p{Cs}/u.test(text) || text.includes("\0"))
      reject(path, "carácter que no se puede guardar");
    if (Buffer.byteLength(text) > MAX_TEXT_BYTES) reject(path, `más de ${MAX_TEXT_BYTES} bytes`);
  }
  const limit = (path: string[], value: number | null | undefined, max: number) => {
    if ((value ?? 0) > max) reject(path, "demasiado grande");
  };
  limit(["parserRev"], e.parserRev, MAX_INT4);
  limit(["contextLimit"], e.contextLimit, MAX_INT4);
  // Caben en su columna, pero de ellos sale el coste.
  for (const [kind, count] of Object.entries(e.tokens)) limit(["tokens", kind], count, MAX_INT4);
  limit(["reported", "costUsd"], e.reported.costUsd, MAX_REPORTED);
  limit(["reported", "credits"], e.reported.credits, MAX_REPORTED);
  // Postgres no tiene año 0, y nada anterior a 1970 puede ser un uso.
  if (new Date(e.occurredAt).getTime() < 0) reject(["occurredAt"], "anterior a 1970");
});

/** Contrato → dominio (ACL de borde: el resto del módulo no ve `UsageEventV1`). */
const toIncoming = (e: UsageEventV1): IncomingUsage => ({
  eventId: e.eventId,
  parserRev: e.parserRev,
  toolVersion: e.tool.version,
  identity: {
    occurredAt: new Date(e.occurredAt),
    deviceId: e.deviceId.toLowerCase() as DeviceId,
    toolKind: e.tool.kind,
    session: {
      externalId: e.session.externalId,
      parentExternalId: e.session.parentExternalId ?? null,
    },
    context: e.context,
    providerRaw: e.provider.raw,
  },
  measures: {
    modelRaw: e.model.raw,
    tokens: e.tokens,
    reportedCostUsd: e.reported.costUsd,
    reportedCredits: e.reported.credits,
    speed: e.speed,
    durationMs: e.durationMs,
    // `user` solo lo emite un CLI anterior: es una llamada del hilo principal, como `agent`.
    initiator: e.initiator === "user" ? "agent" : (e.initiator ?? null),
    effort: e.effort ?? null,
    contextLimit: e.contextLimit ?? null,
    estimated: e.estimated,
  },
});

/** Rutas (`a.b`) de los campos que el contrato no conoce y Zod descarta (D112). */
export const unknownFields = (schema: z.ZodType, value: unknown, prefix = ""): string[] => {
  if (!(schema instanceof z.ZodObject) || typeof value !== "object" || value === null) return [];
  const shape = schema.shape as Record<string, z.ZodType>;
  return Object.entries(value).flatMap(([key, child]) => {
    const field = shape[key];
    const path = `${prefix}${key}`;
    if (!field) return [path];
    const inner = field instanceof z.ZodOptional ? (field.unwrap() as z.ZodType) : field;
    return unknownFields(inner, child, `${path}.`);
  });
};

const eventIdOf = (raw: unknown): string | null => {
  if (typeof raw !== "object" || raw === null || !("eventId" in raw)) return null;
  return typeof raw.eventId === "string" ? raw.eventId.slice(0, 200) : null;
};

const toolKindOf = (raw: unknown): string => {
  const kind = (raw as { tool?: { kind?: unknown } } | null)?.tool?.kind;
  return typeof kind === "string" && /^[a-z][a-z0-9_]{0,40}$/.test(kind) ? kind : "unknown";
};

const deviceIdOf = (raw: unknown): string | null => {
  const id = (raw as { deviceId?: unknown } | null)?.deviceId;
  return typeof id === "string" ? id.toLowerCase().slice(0, 64) : null;
};

const bodyProblem = (c: Context, kind: "too_large" | "unsupported_encoding" | "malformed") =>
  kind === "too_large"
    ? problem(c, 413, "Lote demasiado grande", "≤ 1 MB comprimido y ≤ 10 MB descomprimido.")
    : kind === "unsupported_encoding"
      ? problem(c, 415, "Codificación no admitida", "Solo se admite Content-Encoding: gzip.")
      : problem(c, 400, "Petición no válida", "El cuerpo gzip no se puede descomprimir.");

/** `POST /v1/ingest/events` y `GET /v1/ingest/channels` (los usa el CLI). */
export const ingestRoutes = (deps: {
  ingest: Ingest;
  channels: ChannelRepository;
  limiter: RateLimiter;
}): Hono<Env> =>
  new Hono<Env>()
    .post("/events", async (c) => {
      const body = await readLimitedBody(c.req.raw, LIMITS);
      if (!body.ok) return bodyProblem(c, body.error.kind);
      const json = fromThrowable(
        () => JSON.parse(body.value) as unknown,
        () => null,
      );
      const batch = json.ok ? batchSchema.safeParse(json.value) : null;
      if (!batch?.success) {
        const detail = batch ? describeIssues(batch.error).join("; ") : "No es JSON válido.";
        return problem(c, 400, "Petición no válida", detail);
      }
      const raw = batch.data.events;

      // 60 lotes por minuto y dispositivo; sin dispositivo legible, por persona. La clave lleva la
      // persona: nadie agota el cupo de un dispositivo ajeno enviando su `deviceId`.
      const personId = c.var.current.person.id;
      const devices = new Set(raw.map(deviceIdOf).filter((d) => d !== null));
      for (const device of devices.size ? devices : ["-"]) {
        const key = `${personId}:${device}`;
        const hit = deps.limiter.hit(key);
        if (!hit.allowed) {
          c.header("Retry-After", String(hit.retryAfter));
          return problem(c, 429, "Demasiados lotes", "Más de 60 lotes por minuto del dispositivo.");
        }
      }

      const ignored = new Set<string>();
      const items: BatchItem[] = raw.map((event) => {
        const parsed = storableEvent.safeParse(event);
        if (!parsed.success) {
          return {
            valid: false,
            eventId: eventIdOf(event),
            detail: describeIssues(parsed.error).slice(0, 5).join("; "),
          };
        }
        for (const f of unknownFields(usageEventV1Schema, event)) ignored.add(f);
        return { valid: true, usage: toIncoming(parsed.data) };
      });
      if (ignored.size) {
        const fields = [...ignored].slice(0, MAX_IGNORED_REPORTED).map((f) => f.slice(0, 100));
        c.var.log.warn({ fields }, "ingest: unknown contract fields ignored");
        for (const field of fields) ignoredCounter.add(1, { field });
      }

      const result = await deps.ingest(personId, items);
      if (!result.ok) {
        return problem(
          c,
          403,
          "Dispositivo no autorizado",
          "Algún dispositivo del lote no es tuyo o está revocado.",
          PROBLEM_TYPES.deviceNotAllowed,
        );
      }
      const { accepted, duplicated, superseded, rejected, outcomes } = result.value;
      outcomes.forEach((outcome, i) => {
        eventsCounter.add(1, {
          "tool.kind": toolKindOf(raw[i]),
          outcome: outcome.kind,
          ...(outcome.kind === "rejected" ? { reason: outcome.reason } : {}),
        });
      });
      return c.json({ accepted, duplicated, superseded, rejected });
    })
    .get("/channels", async (c) => {
      const mappings = await deps.channels.all();
      return c.json({
        items: mappings.map((m) => ({ toolKind: m.toolKind, provider: m.providerRaw })),
      });
    });
