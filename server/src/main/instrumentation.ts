// OpenTelemetry de forge-api y forge-worker (D130). Se carga antes que la aplicación:
//   node --import ./src/main/instrumentation.ts src/main/api.ts
// Toda la configuración sale de las variables estándar `OTEL_*` (especificación de OpenTelemetry):
// en local las pone Aspire (`withOtlpExporter`) y en el servidor el compose generado (D129).
// Sin `OTEL_EXPORTER_OTLP_ENDPOINT` (tests, scripts) no se arranca nada: los logs siguen en stdout.
import { register as registerAsyncHooks } from "node:module";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { PinoInstrumentation } from "@opentelemetry/instrumentation-pino";
import { RuntimeNodeInstrumentation } from "@opentelemetry/instrumentation-runtime-node";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { startNodeSdk } from "@opentelemetry/sdk-node";
import { ATTR_SERVICE_NAMESPACE, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";
import { createAddHookMessageChannel } from "import-in-the-middle";
import { register, supportsSyncHooks } from "import-in-the-middle/register-hooks.mjs";

/** Rutas de sondeo: no generan trazas (ruido sin valor). */
const PROBE_PATHS = new Set(["/healthz"]);

const configured = (name: string): boolean => (process.env[name] ?? "").trim() !== "";

const enabled =
  process.env.OTEL_SDK_DISABLED !== "true" &&
  ["", "_TRACES", "_METRICS", "_LOGS"].some((s) => configured(`OTEL_EXPORTER_OTLP${s}_ENDPOINT`));

if (enabled) {
  // Forge es ESM: las instrumentaciones de `pg`, `pino` y `http` necesitan el hook de carga de
  // import-in-the-middle. Síncrono (en el mismo hilo) si el Node lo permite; si no, el asíncrono.
  if (supportsSyncHooks()) {
    register();
  } else {
    const { registerOptions, waitForAllMessagesAcknowledged } = createAddHookMessageChannel();
    registerAsyncHooks("import-in-the-middle/hook.mjs", import.meta.url, registerOptions);
    await waitForAllMessagesAcknowledged();
  }

  const sdk = startNodeSdk({
    // `service.name` y `deployment.environment.name` llegan por OTEL_SERVICE_NAME y
    // OTEL_RESOURCE_ATTRIBUTES; aquí solo lo que es propio de la imagen.
    resourceAttributes: {
      [ATTR_SERVICE_NAMESPACE]: "forge",
      ...(process.env.FORGE_VERSION ? { [ATTR_SERVICE_VERSION]: process.env.FORGE_VERSION } : {}),
    },
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (req) => PROBE_PATHS.has((req.url ?? "").split("?")[0] ?? ""),
      }),
      // fetch (jose → JWKS de Keycloak; más adelante Redmine, GitHub, models.dev, BCE).
      new UndiciInstrumentation(),
      // Solo consultas dentro de una petición o un job: el sondeo de pg-boss no genera trazas.
      new PgInstrumentation({ requireParentSpan: true, ignoreConnectSpans: true }),
      // Correlación (trace_id/span_id en cada línea) y envío de los logs por OTLP.
      new PinoInstrumentation(),
      new RuntimeNodeInstrumentation(),
    ],
  });

  // Vacía lo pendiente al terminar: los entrypoints cierran servidor y pool con SIGTERM y el
  // bucle de eventos se vacía.
  let flushed = false;
  process.once("beforeExit", () => {
    if (flushed) return;
    flushed = true;
    void sdk.shutdown();
  });
}
