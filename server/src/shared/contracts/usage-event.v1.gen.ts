// GENERADO por server/scripts/gen-contracts.mjs desde contracts/usage-event.v1.schema.json.
// No editar a mano. z.object descarta los campos desconocidos (strip, D112).
import { z } from "zod";

export const usageEventV1Schema = z.object({
  schema: z.literal("forge.usage.v1"),
  eventId: z.string().regex(new RegExp("^sha256:[0-9a-f]{64}$")),
  occurredAt: z.string().datetime({ offset: true }),
  deviceId: z.string().uuid(),
  tool: z.object({
    kind: z.string().regex(new RegExp("^[a-z][a-z0-9_]*$")),
    version: z.union([z.string().min(1), z.null()]),
  }),
  parserRev: z.number().int().gte(1),
  session: z.object({
    externalId: z.string().min(1),
    parentExternalId: z.union([z.string().min(1), z.null()]).optional(),
    title: z.null().optional(),
  }),
  provider: z.object({ raw: z.string().min(1) }),
  model: z.object({ raw: z.string().min(1) }),
  tokens: z.object({
    input: z.number().int().gte(0),
    output: z.number().int().gte(0),
    cacheRead: z.number().int().gte(0),
    cacheWrite5m: z.number().int().gte(0),
    cacheWrite1h: z.number().int().gte(0),
    reasoning: z.number().int().gte(0),
  }),
  speed: z.enum(["standard", "fast"]),
  reported: z.object({
    costUsd: z.union([z.number().gte(0), z.null()]),
    credits: z.union([z.number().gte(0), z.null()]),
  }),
  context: z.object({
    repo: z.union([z.string().min(1), z.null()]),
    branch: z.union([z.string().min(1), z.null()]),
    path: z.union([z.string().min(1), z.null()]),
    pathKind: z.union([
      z.literal("posix"),
      z.literal("windows"),
      z.literal("wsl"),
      z.literal(null),
    ]),
  }),
  durationMs: z.union([z.number().int().gte(0), z.null()]),
  initiator: z
    .union([
      z.literal("user"),
      z.literal("agent"),
      z.literal("subagent"),
      z.literal("compaction"),
      z.literal(null),
    ])
    .optional(),
  effort: z
    .union([
      z.literal("low"),
      z.literal("medium"),
      z.literal("high"),
      z.literal("max"),
      z.literal(null),
    ])
    .optional(),
  contextLimit: z.union([z.number().int().gte(1), z.null()]).optional(),
  estimated: z.boolean(),
});
export type UsageEventV1 = z.infer<typeof usageEventV1Schema>;
