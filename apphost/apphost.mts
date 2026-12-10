// AppHost de Forge (Aspire, D129): el mismo modelo sirve para
//   · `aspire run`      entorno local: Postgres y Keycloak en contenedores, API y worker con recarga,
//                       dashboard de Aspire con trazas, métricas y logs (OTLP, D130);
//   · `aspire publish`  genera deploy/compose/ (docker-compose.yaml + .env) para Hetzner, donde
//                       Postgres, Keycloak, Traefik y el backend OTLP ya existen (D8, D126);
//   · `aspire do push`  construye server/Dockerfile y publica la imagen en Harbor.
// Los nombres de variables de los servicios son los de `server/src/shared/config/env.ts` y los
// estándar `OTEL_*`: el servidor no sabe que lo orquesta Aspire.
import {
  type ContainerResource,
  createBuilder,
  type NodeAppResource,
  OtlpProtocol,
  refExpr,
  type Service,
} from "./.aspire/modules/aspire.mjs";

const SERVER_DIR = "../server";
/** Harbor del área (D126). `FORGE_REGISTRY` solo para probar la publicación contra un registro local. */
const REGISTRY = process.env.FORGE_REGISTRY ?? "registry.devhi.com.es";
const IMAGE = "hiberus/forge/server";
/** Etiqueta que publica `aspire do push` (CI la fija desde `server-vX.Y.Z`). */
const IMAGE_TAG = process.env.FORGE_IMAGE_TAG ?? "dev";
const INSTRUMENTATION = ["--import", "./src/main/instrumentation.ts"];

const builder = await createBuilder();
const isRun = await builder.executionContext().isRunMode();

// ── Destino de publicación: Docker Compose en el servidor Hetzner ─────────────────────────────
const hetzner = await builder
  .addDockerComposeEnvironment("hetzner")
  .withDashboard({ enabled: false });
/** Redes Docker de la infraestructura existente (Traefik y Postgres). */
const NETWORKS = { proxy: "proxy", db: "postgres" } as const;
await hetzner.configureComposeFile(async (file) => {
  await file.name.set("forge");
  // El modelo de compose de Aspire usa el nombre como clave: si el servidor usa otras redes, se
  // cambian aquí y se vuelve a publicar.
  for (const name of Object.values(NETWORKS)) await file.addNetwork(name, { external: true });
});
// Solo variables que el servidor tiene que rellenar: las imágenes las fija el propio compose.
await hetzner.configureEnvFile(async (vars) => {
  for (const key of await vars.keys()) if (key.endsWith("_IMAGE")) await vars.remove(key);
});

const harbor = await builder.addContainerRegistry("harbor", REGISTRY);

// ── Dependencias: contenedores en local, existentes en el servidor ────────────────────────────
/** Local: contenedores con datos de prueba. Postgres 15 es la versión mínima de Forge (10 § Despliegue). */
const localDependencies = async () => {
  const postgres = await builder.addPostgres("postgres").withImageTag("15-alpine").withDataVolume();
  const forgeDb = await postgres.addDatabase("forge-db", { databaseName: "forge" });
  // Realm `forge-dev` con los clientes de Forge y usuarios de prueba (deploy/README.md).
  const keycloak = await builder
    .addKeycloak("keycloak", { port: 8180 })
    .withRealmImport("../deploy/keycloak/dev");
  return {
    databaseUrl: await forgeDb.uriExpression(),
    keycloakIssuer: refExpr`${await keycloak.getEndpoint("http")}/realms/forge-dev`,
    waitFor: [forgeDb, keycloak],
  };
};

/** Servidor: lo existente entra como parámetros del `.env` que acompaña al compose. */
const serverParameters = async () => ({
  databaseUrl: await builder.addParameter("database-url", { secret: true }),
  keycloakIssuer: await builder.addParameter("keycloak-issuer"),
  // Opcionales (vacío = sin definir): URL interna del JWKS si el contenedor no llega a la pública,
  // y cabeceras de autenticación del backend OTLP.
  keycloakJwksUrl: await builder.addParameter("keycloak-jwks-url"),
  // Backend OTLP existente (Grafana/Loki/Tempo/Prometheus en otel.devhi.com.es, D130).
  otelEndpoint: await builder.addParameter("otel-endpoint"),
  otelHeaders: await builder.addParameter("otel-headers", { secret: true }),
});

const local = isRun ? await localDependencies() : null;
const server = isRun ? null : await serverParameters();

/** Variables comunes de forge-api y forge-worker. */
const configure = async (
  app: NodeAppResource | ContainerResource,
  service: string,
): Promise<void> => {
  await app.withEnvironment("KEYCLOAK_AUDIENCE", "forge-api");
  if (local) {
    await app
      .withEnvironment("DATABASE_URL", local.databaseUrl)
      .withEnvironment("KEYCLOAK_ISSUER", local.keycloakIssuer)
      // Endpoint, protocolo, cabeceras y nombre del servicio hacia el dashboard de Aspire.
      .withOtlpExporter({ protocol: OtlpProtocol.HttpProtobuf })
      .withEnvironment("OTEL_RESOURCE_ATTRIBUTES", "deployment.environment.name=development")
      .withEnvironment("LOG_LEVEL", "debug");
    for (const dependency of local.waitFor) await app.waitFor(dependency);
  }
  if (server) {
    await app
      .withEnvironment("DATABASE_URL", server.databaseUrl)
      .withEnvironment("KEYCLOAK_ISSUER", server.keycloakIssuer)
      .withEnvironment("KEYCLOAK_JWKS_URL", server.keycloakJwksUrl)
      .withEnvironment("OTEL_EXPORTER_OTLP_ENDPOINT", server.otelEndpoint)
      .withEnvironment("OTEL_EXPORTER_OTLP_HEADERS", server.otelHeaders)
      .withEnvironment("OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf")
      .withEnvironment("OTEL_SERVICE_NAME", service)
      .withEnvironment("OTEL_RESOURCE_ATTRIBUTES", "deployment.environment.name=production")
      .withEnvironment("TZ", "UTC");
  }
};

/** Servicio de compose sobre la imagen de Harbor, con la etiqueta que fije `FORGE_TAG` (D125). */
const composeService = async (svc: Service, networks: string[]): Promise<void> => {
  await svc.image.set(`${REGISTRY}/${IMAGE}:\${FORGE_TAG:-latest}`);
  await svc.restart.set("unless-stopped");
  for (const n of networks) await svc.networks.add(n);
};

// ── forge-api ─────────────────────────────────────────────────────────────────────────────────
const api = await builder
  .addNodeApp("forge-api", SERVER_DIR, "src/main/api.ts")
  .withPnpm({ install: false })
  .withRunScript("dev:api")
  // Local: http://localhost:3000. Servidor: 8080 dentro de la red, solo a través de Traefik.
  .withHttpEndpoint(isRun ? { env: "PORT", port: 3000 } : { env: "PORT", targetPort: 8080 })
  .withHttpHealthCheck({ path: "/healthz" });
await configure(api, "forge-api");
await api
  .publishAsDockerFile(async (container: ContainerResource) => {
    await container
      .withDockerfile("..", { dockerfilePath: "server/Dockerfile" })
      .withBuildArg("FORGE_VERSION", IMAGE_TAG);
  })
  .withContainerRegistry(harbor)
  .withRemoteImageName(IMAGE)
  .withRemoteImageTag(IMAGE_TAG)
  .publishAsDockerComposeService(async (_resource, svc) => {
    await composeService(svc, [NETWORKS.proxy, NETWORKS.db]);
    // Traefik existente (labels); entrypoint y certresolver se pueden cambiar en el entorno.
    // `${VAR:-defecto}` es interpolación de Docker Compose, no de JavaScript.
    const labels: Record<string, string> = {
      "traefik.enable": "true",
      "traefik.docker.network": NETWORKS.proxy,
      "traefik.http.routers.forge.rule": "Host(`forge.devhi.com.es`)",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: interpolación de Docker Compose
      "traefik.http.routers.forge.entrypoints": "${TRAEFIK_ENTRYPOINT:-websecure}",
      "traefik.http.routers.forge.tls": "true",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: interpolación de Docker Compose
      "traefik.http.routers.forge.tls.certresolver": "${TRAEFIK_CERTRESOLVER:-letsencrypt}",
      "traefik.http.services.forge.loadbalancer.server.port": "8080",
    };
    for (const [k, v] of Object.entries(labels)) await svc.labels.set(k, v);
  });

// ── forge-worker: mismo código, otro entrypoint ───────────────────────────────────────────────
// En local, proceso Node con recarga. En el servidor, un contenedor de la misma imagen que
// forge-api (una sola imagen que construir y publicar, 10 § Despliegue).
if (isRun) {
  const worker = await builder
    .addNodeApp("forge-worker", SERVER_DIR, "src/main/worker.ts")
    .withPnpm({ install: false })
    .withRunScript("dev:worker");
  await configure(worker, "forge-worker");
  // forge-api aplica las migraciones; el worker espera al esquema (D125).
  await worker.waitFor(api);
} else {
  const worker = await builder
    .addContainer("forge-worker", `${REGISTRY}/${IMAGE}`)
    .withImageTag(IMAGE_TAG)
    .withArgs(["node", ...INSTRUMENTATION, "src/main/worker.ts"]);
  await configure(worker, "forge-worker");
  await worker.waitFor(api).publishAsDockerComposeService(async (_resource, svc) => {
    await composeService(svc, [NETWORKS.db]);
  });
}

await builder.build().run();
