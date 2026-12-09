import { context, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RequestVariables, requestContext } from "../../src/shared/http/request-context.ts";
import { createLogger } from "../../src/shared/logging/logger.ts";

// El span del servidor lo crea instrumentation-http; aquí se simula para probar el middleware.
const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
const contextManager = new AsyncLocalStorageContextManager();

beforeAll(() => {
  context.setGlobalContextManager(contextManager.enable());
  trace.setGlobalTracerProvider(provider);
});
afterAll(async () => {
  await provider.shutdown();
  context.disable();
  trace.disable();
});

const app = new Hono<{ Variables: RequestVariables }>();
app.use(requestContext(createLogger("forge-api", "silent")));
const v1 = new Hono();
v1.get("/work-items/:id", (c) => c.json({ id: c.req.param("id") }));
app.route("/v1", v1);

const serverSpan = async (path: string) => {
  exporter.reset();
  const span = trace.getTracer("test").startSpan("GET");
  await context.with(trace.setSpan(context.active(), span), () => app.request(path));
  span.end();
  return exporter.getFinishedSpans()[0];
};

describe("requestContext y OpenTelemetry (D130)", () => {
  it("nombra el span con la ruta de Hono, sin el id", async () => {
    const span = await serverSpan("/v1/work-items/42");
    expect(span?.name).toBe("GET /v1/work-items/:id");
    expect(span?.attributes["http.route"]).toBe("/v1/work-items/:id");
  });

  it("una ruta inexistente no inventa http.route", async () => {
    const span = await serverSpan("/nada");
    expect(span?.name).toBe("GET");
    expect(span?.attributes["http.route"]).toBeUndefined();
  });
});
