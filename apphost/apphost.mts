// AppHost de Forge (Aspire, D129): el mismo modelo sirve para
//   · `aspire run`      entorno local: Postgres y Keycloak en contenedores, API y worker con recarga,
//                       el daemon del CLI contra la API local y el dashboard de Aspire con trazas,
//                       métricas y logs (OTLP, D130);
//   · `aspire publish`  genera deploy/compose/ (docker-compose.yaml + .env) para el servidor, donde
//                       Postgres, Keycloak, el proxy inverso y el agente OTLP ya existen (D8, D126);
//   · `aspire do push`  construye server/Dockerfile y publica la imagen en Harbor.
// Los nombres de variables de los servicios son los de `server/src/shared/config/env.ts` y los
// estándar `OTEL_*`: el servidor no sabe que lo orquesta Aspire.
import { resolve } from "node:path";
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
/**
 * Distribución del CLI (D134): forge-api hace de proxy de las GitHub Releases `cli-v*` de este
 * repositorio (público) y no sirve nada que no firme esta clave ed25519. Es la pública, la misma
 * que lleva el CLI en `cli/internal/update/key.go` (D131; un test comprueba que coinciden).
 */
const CLI_RELEASES_REPO = "hiberus-industria/forge-revamp";
const RELEASE_PUBLIC_KEY = "JNpOSKQl8hUIOBOtQUMmWTiQTWHUoPuDKofoC43U4s8=";
/**
 * Anillo de claves de desarrollo (10 § Seguridad): solo cifra claves de Redmine de prueba en el
 * Postgres local. El del servidor es un secreto del `.env` (`encryption-keys`) y no está en el repo.
 */
const DEV_ENCRYPTION_KEYS = "dev:Zm9yZ2UtZGV2LW9ubHktZW5jcnlwdGlvbi1rZXktMzI=";
/** Organización de GitHub donde está instalada la App de Forge (D17, D28, P2.3c). */
const GITHUB_ORG = "hiberus-industria";
// Fecha de lanzamiento (D179): una issue entregada es la cerrada como completada desde ella.
// Es el despliegue al equipo tras P2.5; la misma en local para ver lo que verá el equipo.
const RELEASE_LAUNCH_DATE = "2026-12-15";

const builder = await createBuilder();
const isRun = await builder.executionContext().isRunMode();
/** En local se puede adelantar (`FORGE_LAUNCH_DATE=2026-09-01 make dev`) para ver meses con historia. */
const LAUNCH_DATE = (isRun && process.env.FORGE_LAUNCH_DATE) || RELEASE_LAUNCH_DATE;

// ── Destino de publicación: Docker Compose en el servidor ─────────────────────────────────────
const hetzner = await builder
  .addDockerComposeEnvironment("hetzner")
  .withDashboard({ enabled: false });
/**
 * Red Docker externa del agente OTLP local del servidor (D130): los servicios envían la telemetría
 * a `http://alloy:4318` y el agente la reenvía al backend. Postgres y Keycloak se alcanzan por
 * nombre DNS y el proxy inverso entra por el puerto publicado (D126).
 */
const TELEMETRY_NETWORK = "alloy";
/** Puerto del host por el que el proxy inverso llega a forge-api (en el contenedor, 8080). */
const API_HOST_PORT = 3000;
await hetzner.configureComposeFile(async (file) => {
  await file.name.set("forge");
  await file.addNetwork(TELEMETRY_NETWORK, { external: true });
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
  // Solo http: con el certificado de desarrollo, Aspire sirve el endpoint `http` por https y
  // el CLI (Go, fuera de Aspire) no confía en él. Así el issuer es siempre
  // http://localhost:8180/realms/forge-dev, el mismo para la API, el CLI y la SPA (P1.3b2).
  const keycloak = await builder
    .addKeycloak("keycloak", { port: 8180 })
    .withoutHttpsCertificate()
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
  // Opcionales (vacío = sin definir): URL del JWKS si el contenedor no llega a la del issuer,
  // y cabeceras de autenticación si el endpoint OTLP las pide.
  keycloakJwksUrl: await builder.addParameter("keycloak-jwks-url"),
  // Agente OTLP local (`http://alloy:4318`), que reenvía al backend de observabilidad (D130).
  otelEndpoint: await builder.addParameter("otel-endpoint"),
  otelHeaders: await builder.addParameter("otel-headers", { secret: true }),
  // Versión mínima del CLI que publica el heartbeat (X.Y.Z; vacío = 0.0.0).
  minCliVersion: await builder.addParameter("min-cli-version"),
  // Redmine (D18, P2.3a): URL base y anillo de claves `versión:<base64>,…` (la activa primero).
  // Vacíos = sin Redmine (no se guardan claves ni se sincroniza el catálogo).
  redmineUrl: await builder.addParameter("redmine-url"),
  encryptionKeys: await builder.addParameter("encryption-keys", { secret: true }),
  // GitHub App (P2.3c): id y clave privada (worker) y secreto del webhook (API). Vacíos = sin GitHub.
  githubAppId: await builder.addParameter("github-app-id"),
  githubAppPrivateKey: await builder.addParameter("github-app-private-key", { secret: true }),
  githubWebhookSecret: await builder.addParameter("github-webhook-secret", { secret: true }),
  // URL pública de la SPA (`https://…`, sin barra final): el comentario de la PR enlaza a la ficha
  // de la issue (P3.4b). Vacía = la línea de referencia va sin enlace.
  webUrl: await builder.addParameter("web-url"),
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
      .withEnvironment("LOG_LEVEL", "debug")
      // Redmine real solo si quien desarrolla lo pide (`FORGE_REDMINE_URL=… make dev`).
      .withEnvironment("FORGE_REDMINE_URL", process.env.FORGE_REDMINE_URL ?? "")
      .withEnvironment("FORGE_ENCRYPTION_KEYS", DEV_ENCRYPTION_KEYS);
    for (const dependency of local.waitFor) await app.waitFor(dependency);
  }
  if (server) {
    await app
      .withEnvironment("DATABASE_URL", server.databaseUrl)
      .withEnvironment("KEYCLOAK_ISSUER", server.keycloakIssuer)
      .withEnvironment("KEYCLOAK_JWKS_URL", server.keycloakJwksUrl)
      .withEnvironment("OTEL_EXPORTER_OTLP_ENDPOINT", server.otelEndpoint)
      .withEnvironment("OTEL_EXPORTER_OTLP_HEADERS", server.otelHeaders)
      .withEnvironment("FORGE_REDMINE_URL", server.redmineUrl)
      .withEnvironment("FORGE_ENCRYPTION_KEYS", server.encryptionKeys)
      .withEnvironment("OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf")
      .withEnvironment("OTEL_SERVICE_NAME", service)
      .withEnvironment("OTEL_RESOURCE_ATTRIBUTES", "deployment.environment.name=production")
      .withEnvironment("TZ", "UTC")
      // Explícitos aunque coincidan con el valor por defecto de env.ts: el compose dice lo que corre.
      .withEnvironment("LOG_LEVEL", "info")
      .withEnvironment("SCHEMA_WAIT_SECONDS", "300");
  }
};

/**
 * GitHub App en el worker (lee repos e issues, P2.3c). En local, solo si quien desarrolla la pasa
 * (`FORGE_GITHUB_APP_ID=… FORGE_GITHUB_APP_PRIVATE_KEY=… make dev`): sin ella no se sincroniza.
 * El comentario de la PR (P3.4b) necesita además la fecha de lanzamiento (lo normal de cada tipo,
 * D179) y la URL pública de la SPA para enlazar la ficha.
 */
const configureWorker = async (worker: NodeAppResource | ContainerResource): Promise<void> => {
  await worker
    .withEnvironment("FORGE_LAUNCH_DATE", LAUNCH_DATE)
    .withEnvironment("FORGE_WEB_URL", server ? server.webUrl : "http://localhost:5173")
    .withEnvironment("FORGE_GITHUB_ORG", GITHUB_ORG)
    .withEnvironment(
      "FORGE_GITHUB_APP_ID",
      server ? server.githubAppId : (process.env.FORGE_GITHUB_APP_ID ?? ""),
    )
    .withEnvironment(
      "FORGE_GITHUB_APP_PRIVATE_KEY",
      server ? server.githubAppPrivateKey : (process.env.FORGE_GITHUB_APP_PRIVATE_KEY ?? ""),
    );
};

/** Servicio de compose sobre la imagen de Harbor, con la etiqueta que fije `FORGE_TAG` (D125). */
const composeService = async (svc: Service): Promise<void> => {
  await svc.image.set(`${REGISTRY}/${IMAGE}:\${FORGE_TAG:-latest}`);
  await svc.restart.set("unless-stopped");
  await svc.networks.add(TELEMETRY_NETWORK);
};

// ── forge-api ─────────────────────────────────────────────────────────────────────────────────
const api = await builder
  .addNodeApp("forge-api", SERVER_DIR, "src/main/api.ts")
  .withPnpm({ install: false })
  .withRunScript("dev:api")
  // Local: http://localhost:3000. Servidor: 8080 en el contenedor, publicado en el puerto
  // API_HOST_PORT del host para el proxy inverso, que termina TLS (D126).
  .withHttpEndpoint(isRun ? { env: "PORT", port: 3000 } : { env: "PORT", targetPort: 8080 })
  .withHttpHealthCheck({ path: "/healthz" });
await configure(api, "forge-api");
// Solo la API responde al heartbeat del CLI (08 § Daemon) y anuncia su cliente de Keycloak
// (`GET /v1/cli/config`, P1.3b2).
await api
  .withEnvironment("FORGE_MIN_CLI_VERSION", server ? server.minCliVersion : "0.0.0")
  .withEnvironment("KEYCLOAK_CLI_CLIENT_ID", "forge-cli")
  // Issues entregadas (D99, D179): Issues, la ficha, Tu trabajo y lo normal de cada tipo.
  .withEnvironment("FORGE_LAUNCH_DATE", LAUNCH_DATE)
  // `/install.sh`, `/install.ps1`, `/downloads/*` y `/v1/cli/versions` (D134). Necesita salida
  // HTTPS a GitHub; la caché va al disco del contenedor y se rellena sola tras un redespliegue.
  .withEnvironment("FORGE_CLI_RELEASES_REPO", CLI_RELEASES_REPO)
  .withEnvironment("FORGE_RELEASE_PUBLIC_KEY", RELEASE_PUBLIC_KEY)
  .withEnvironment("FORGE_DOWNLOADS_CACHE_DIR", "/tmp/forge-downloads")
  // `POST /webhooks/github` (P2.3c). En local GitHub no llega: vacío salvo que se pase.
  .withEnvironment(
    "FORGE_GITHUB_WEBHOOK_SECRET",
    server ? server.githubWebhookSecret : (process.env.FORGE_GITHUB_WEBHOOK_SECRET ?? ""),
  );
// La API solo acepta tokens pedidos por forge-cli o forge-web (claim `azp`). En local, también los
// del cliente de tests del realm forge-dev (password grant de los e2e). No llega al compose.
if (local) await api.withEnvironment("KEYCLOAK_EXTRA_CLIENT_IDS", "forge-dev-tests");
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
    await composeService(svc);
    await svc.ports.add(`${API_HOST_PORT}:8080`);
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
  await configureWorker(worker);
  // forge-api aplica las migraciones; el worker espera al esquema (D125).
  await worker.waitFor(api);
} else {
  const worker = await builder
    .addContainer("forge-worker", `${REGISTRY}/${IMAGE}`)
    .withImageTag(IMAGE_TAG)
    .withArgs(["node", ...INSTRUMENTATION, "src/main/worker.ts"]);
  await configure(worker, "forge-worker");
  await configureWorker(worker);
  await worker.waitFor(api).publishAsDockerComposeService(async (_resource, svc) => {
    await composeService(svc);
  });
}

// ── forge-web: la SPA (P2.1a) ───────────────────────────────────────────────────────────────────
// Local: el servidor de Vite con recarga en http://localhost:5173 (registrado en el cliente
// `forge-web` del realm forge-dev), que reenvía `/v1` a forge-api: mismo origen, como en el
// servidor. Al publicar no es un servicio: server/Dockerfile compila la SPA dentro de la imagen y
// forge-api la sirve desde FORGE_WEB_DIR con la CSP (10 § Seguridad).
if (isRun) {
  const web = await builder
    .addViteApp("forge-web", "../web")
    .withPnpm({ install: false })
    .withHttpEndpointCallback(async (endpoint) => {
      await endpoint.port.set(5173);
    })
    .withEnvironment("FORGE_API_URL", await api.getEndpoint("http"));
  await web.waitFor(api);
} else {
  await api.withEnvironment("FORGE_WEB_DIR", "/app/web");
}

// ── forge-daemon: el daemon del CLI contra la API local (solo desarrollo, P1.3b2) ────────────────
// Usa su propio centro en `.forge-dev/` (FORGE_HOME), no el `~/forge` de quien desarrolla. Ahí
// traduce el diario del receptor de más abajo. Hasta `make dev-login` no lee nada: sin
// dispositivo registrado, cada pasada lo dice en el log.
if (isRun) {
  const daemon = await builder
    .addExecutable("forge-daemon", "go", "../cli", [
      "run",
      "./cmd/forge",
      "daemon",
      "--interval=30s",
    ])
    .withEnvironment("FORGE_HOME", resolve(import.meta.dirname, "../.forge-dev"))
    .withEnvironment("FORGE_SERVER_URL", await api.getEndpoint("http"))
    .withOtlpExporter({ protocol: OtlpProtocol.HttpProtobuf })
    .withEnvironment("OTEL_SERVICE_NAME", "forge-cli")
    .withEnvironment("OTEL_RESOURCE_ATTRIBUTES", "deployment.environment.name=development");
  await daemon.waitFor(api);

  // ── forge-receiver: el receptor de telemetría de las herramientas (P4.1a) ──────────────────────
  // En el mismo centro y en 127.0.0.1:47300 (`[telemetry] port` lo cambia): el puerto de un Forge
  // instalado en el mismo equipo es otro. No espera a nadie: solo escribe su diario.
  const receiver = await builder
    .addExecutable("forge-receiver", "go", "../cli", ["run", "./cmd/forge", "receiver"])
    .withEnvironment("FORGE_HOME", resolve(import.meta.dirname, "../.forge-dev"))
    .withOtlpExporter({ protocol: OtlpProtocol.HttpProtobuf })
    .withEnvironment("OTEL_SERVICE_NAME", "forge-cli")
    .withEnvironment("OTEL_RESOURCE_ATTRIBUTES", "deployment.environment.name=development");

  // ── forge-signals: una sesión inventada de Claude Code (P4.2a) ─────────────────────────────────
  // Le manda al receptor lo que enviaría la herramienta (canal mapeado, D58), con este repo como
  // carpeta: el uso falso recorre el mismo camino que uno real.
  const fakeSignals = await builder
    .addExecutable("forge-signals", "go", "../cli", ["run", "./tools/devsignals"])
    .withEnvironment("FORGE_HOME", resolve(import.meta.dirname, "../.forge-dev"));
  await fakeSignals.waitFor(receiver);
}

await builder.build().run();
