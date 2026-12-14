// `POST /webhooks/github` (09, D121): firma HMAC `X-Hub-Signature-256` con el secreto del webhook
// de la App, dedupe por `X-GitHub-Delivery` y un job que relee el recurso. La respuesta es rápida:
// GitHub corta a los 10 s y no reintenta solo (lo perdido lo recoge `catalog.syncGithub`).
import { createHmac, timingSafeEqual } from "node:crypto";
import { metrics } from "@opentelemetry/api";
import { Hono } from "hono";
import type { CodeHostSignal } from "../../modules/catalog/index.ts";
import { readLimitedBody } from "../../shared/http/limited-body.ts";
import { problem } from "../../shared/http/problem.ts";
import type { RequestVariables } from "../../shared/http/request-context.ts";
import { type Clock, fromThrowable } from "../../shared/kernel/index.ts";
import { translateWebhook } from "./translator.ts";

/**
 * Se lee antes de comprobar la firma: el límite corta cuerpos absurdos sin autenticar. Los eventos
 * que lee Forge ocupan pocos KB (una issue con un cuerpo largo, unas decenas).
 */
const MAX_BODY_BYTES = 5 * 1024 * 1024;

const meter = metrics.getMeter("forge.catalog");
const received = meter.createCounter("forge.catalog.github.webhooks", {
  description: "Webhooks de GitHub recibidos, por evento y resultado.",
  unit: "{delivery}",
});

/** Comprueba `sha256=<hex>` contra el HMAC-SHA256 del cuerpo, en tiempo constante. */
export const validSignature = (secret: string, body: string, header: string | null): boolean => {
  if (!header?.startsWith("sha256=")) return false;
  const given = Buffer.from(header.slice("sha256=".length), "hex");
  const expected = createHmac("sha256", secret).update(body, "utf8").digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
};

export interface WebhookDeps {
  readonly secret: string;
  readonly clock: Clock;
  /** `false` si ese aviso ya llegó (D121). */
  readonly record: (deliveryId: string, event: string) => Promise<boolean>;
  readonly forget: (deliveryId: string) => Promise<void>;
  /** Encola la relectura; `false` si no se pudo. */
  readonly enqueue: (signal: CodeHostSignal) => Promise<boolean>;
}

/** Eventos de la App que se leen fuera de P2.3c (PRs, revisiones, CI: P3.1); se contestan sin más. */
const KNOWN = /^[a-z_0-9]+$/;

export const githubWebhookRoutes = (deps: WebhookDeps) => {
  const app = new Hono<{ Variables: RequestVariables }>();
  app.post("/", async (c) => {
    const event = c.req.header("x-github-event") ?? "";
    const delivery = c.req.header("x-github-delivery") ?? "";
    const count = (result: string) =>
      received.add(1, {
        "forge.github.event": KNOWN.test(event) ? event : "invalid",
        "forge.result": result,
      });
    const body = await readLimitedBody(c.req.raw, {
      maxRawBytes: MAX_BODY_BYTES,
      maxDecodedBytes: MAX_BODY_BYTES,
    });
    if (!body.ok) {
      count("too_large");
      return problem(c, 413, "Cuerpo demasiado grande");
    }
    if (!validSignature(deps.secret, body.value, c.req.header("x-hub-signature-256") ?? null)) {
      count("unauthorized");
      return problem(c, 401, "Firma no válida");
    }
    if (!KNOWN.test(event) || delivery === "" || delivery.length > 100) {
      count("malformed");
      return problem(c, 400, "Faltan X-GitHub-Event o X-GitHub-Delivery");
    }
    const payload = fromThrowable(
      () => JSON.parse(body.value) as unknown,
      () => "json" as const,
    );
    if (!payload.ok) {
      count("malformed");
      return problem(c, 400, "JSON no válido");
    }
    const signal = translateWebhook(event, payload.value, deps.clock.now());
    if (!signal.ok) {
      c.var.log?.warn({ event, delivery, reason: signal.error.reason }, "github webhook malformed");
      count("malformed");
      return problem(c, 400, "Payload inesperado");
    }
    if (signal.value === null) {
      count("ignored");
      return c.body(null, 204);
    }
    if (!(await deps.record(delivery, event))) {
      count("duplicate");
      return c.json({ status: "duplicate" as const });
    }
    if (!(await deps.enqueue(signal.value))) {
      // Sin job, el aviso no cuenta como recibido: una reentrega manual lo vuelve a intentar.
      await deps.forget(delivery);
      count("error");
      return problem(c, 503, "No se pudo encolar");
    }
    count("accepted");
    return c.json({ status: "accepted" as const }, 202);
  });
  return app;
};
