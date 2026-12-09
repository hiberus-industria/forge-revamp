import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const SERVER = resolve(import.meta.dirname, "../..");

/** Carga `main/instrumentation.ts` como en la imagen y comprueba si registró un TracerProvider. */
const probe = async (env: Record<string, string>) => {
  const script = `
    import { trace } from "@opentelemetry/api";
    const t = trace.getTracerProvider();
    console.log(JSON.stringify({ sdk: (t.getDelegate?.() ?? t).constructor.name }));
  `;
  const { stdout } = await run(
    process.execPath,
    ["--import", "./src/main/instrumentation.ts", "--input-type=module", "-e", script],
    { cwd: SERVER, env: { PATH: process.env.PATH ?? "", ...env }, timeout: 20_000 },
  );
  return JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}") as { sdk: string };
};

describe("main/instrumentation.ts (D130)", () => {
  it("sin OTEL_EXPORTER_OTLP_ENDPOINT no arranca el SDK", async () => {
    expect((await probe({})).sdk).toBe("NoopTracerProvider");
  });

  it("con endpoint arranca el SDK y el proceso termina limpio", async () => {
    const { sdk } = await probe({
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9",
      OTEL_SERVICE_NAME: "forge-test",
      OTEL_METRICS_EXPORTER: "none",
    });
    expect(sdk).not.toBe("NoopTracerProvider");
  });
});
