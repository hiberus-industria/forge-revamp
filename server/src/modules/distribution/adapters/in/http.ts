import { metrics } from "@opentelemetry/api";
import { Hono } from "hono";
import { problem } from "../../../../shared/http/problem.ts";
import type { RequestVariables } from "../../../../shared/http/request-context.ts";
import type { Distribution, DistributionError } from "../../application/distribution.ts";

/** Scripts de instalación (`server/install/`), servidos tal cual: cortos y legibles (D64). */
export interface InstallScripts {
  readonly sh: string;
  readonly ps1: string;
}

const meter = metrics.getMeter("forge.distribution");
const downloads = meter.createCounter("forge.cli.downloads", {
  description: "Descargas de la distribución del CLI, por fichero, resultado y caché (D134).",
  unit: "{download}",
});

const CONTENT_TYPE = {
  archive: { "tar.gz": "application/gzip", zip: "application/zip" },
  text: "text/plain; charset=utf-8",
} as const;

const fail = (c: Parameters<typeof problem>[0], e: DistributionError): Response => {
  switch (e.kind) {
    case "not_found":
      return problem(c, 404, "No encontrado");
    case "unavailable":
      return problem(c, 503, "Descargas no disponibles", "No se puede consultar la release ahora.");
    case "invalid_release":
      return problem(
        c,
        502,
        "Release no válida",
        "La release no pasa la verificación de firma y SHA-256.",
      );
  }
};

/** Rutas públicas de distribución (09 § Distribución): sin autenticación. */
export const distributionRoutes = (deps: {
  distribution: Distribution;
  scripts: InstallScripts;
}): Hono<{ Variables: RequestVariables }> => {
  const app = new Hono<{ Variables: RequestVariables }>();
  const script = (body: string) => () =>
    new Response(body, {
      headers: { "Content-Type": CONTENT_TYPE.text, "Cache-Control": "no-cache" },
    });

  app.get("/install.sh", script(deps.scripts.sh));
  app.get("/install.ps1", script(deps.scripts.ps1));

  app.get("/v1/cli/versions", async (c) => {
    const r = await deps.distribution.versions();
    if (!r.ok) return fail(c, r.error);
    c.header("Cache-Control", "public, max-age=60");
    return c.json(r.value);
  });

  app.get("/downloads/:version/:file", async (c) => {
    const r = await deps.distribution.file(c.req.param("version"), c.req.param("file"));
    if (!r.ok) {
      // El aviso de una release que no pasa la verificación lo da el módulo (onInvalidRelease).
      downloads.add(1, { "forge.download.result": r.error.kind });
      return fail(c, r.error);
    }
    const { file, bytes, cache } = r.value;
    downloads.add(1, {
      "forge.download.result": "ok",
      "forge.download.file": file.kind,
      "forge.download.cache": cache,
      ...(file.kind === "archive" ? { "os.type": file.os, "host.arch": file.arch } : {}),
    });
    const type =
      file.kind === "archive"
        ? CONTENT_TYPE.archive[file.name.endsWith(".zip") ? "zip" : "tar.gz"]
        : CONTENT_TYPE.text;
    // Los bytes salen de fetch o de disco: siempre sobre un ArrayBuffer (nunca compartido).
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
      "Content-Type": type,
      "Content-Length": String(bytes.byteLength),
      // Una versión publicada no cambia (releases inmutables, D134).
      "Cache-Control": "public, max-age=31536000, immutable",
      ...(file.kind === "archive"
        ? { "Content-Disposition": `attachment; filename="${file.name}"` }
        : {}),
    });
  });

  return app;
};
