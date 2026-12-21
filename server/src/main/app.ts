import { Hono } from "hono";
import type { CatalogModule } from "../modules/catalog/index.ts";
import type { DistributionModule } from "../modules/distribution/index.ts";
import {
  type AuthenticatedEnv,
  deviceRoutes,
  type IdentityModule,
  meRoutes,
  myDeviceRoutes,
  requireManager,
  requirePerson,
  resyncRoutes,
  trackerKeyRoutes,
} from "../modules/identity/index.ts";
import type { PricingModule } from "../modules/pricing/index.ts";
import type { ReportingModule } from "../modules/reporting/index.ts";
import type { TimesheetsModule } from "../modules/timesheets/index.ts";
import type { UsageModule } from "../modules/usage/index.ts";
import type { createPeriodClose } from "../modules/valuation/index.ts";
import { problem } from "../shared/http/problem.ts";
import { type RequestVariables, requestContext } from "../shared/http/request-context.ts";
import { securityHeaders } from "../shared/http/security-headers.ts";
import { type SpaBundle, spaRoutes } from "../shared/http/spa.ts";
import type { Logger } from "../shared/logging/logger.ts";

/** Dónde se autentica un cliente público (`GET /v1/cli/config`, `GET /v1/web/config`). */
export interface OidcClientConfig {
  /** Issuer de Keycloak: el mismo con el que la API valida los tokens. */
  readonly issuer: string;
  readonly clientId: string;
}

export interface AppDeps {
  readonly logger: Logger;
  /** `POST /webhooks/github` (firma HMAC); nulo sin secreto del webhook (P2.3c). */
  readonly githubWebhooks?: Hono<{ Variables: RequestVariables }> | null;
  readonly cliConfig: OidcClientConfig;
  readonly webConfig: OidcClientConfig;
  /** SPA compilada; sin ella (en local la sirve Vite), forge-api solo sirve la API. */
  readonly spa: SpaBundle | null;
  readonly identity: IdentityModule;
  readonly usage: UsageModule;
  readonly pricing: PricingModule;
  readonly catalog: CatalogModule;
  readonly reporting: ReportingModule;
  readonly timesheets: TimesheetsModule;
  /** `/v1/periods` (manager): cierre de mes (P3.3a). */
  readonly periods: ReturnType<typeof createPeriodClose>["routes"];
  readonly distribution: DistributionModule;
}

/** Composición de rutas HTTP. Sin I/O propio: lo reciben los módulos ya construidos. */
export const buildApp = ({
  logger,
  githubWebhooks,
  cliConfig,
  webConfig,
  spa,
  identity,
  usage,
  pricing,
  catalog,
  reporting,
  timesheets,
  periods,
  distribution,
}: AppDeps): Hono<{ Variables: RequestVariables }> => {
  const app = new Hono<{ Variables: RequestVariables }>();
  app.use(requestContext(logger));
  // CSP y demás cabeceras en todas las respuestas (10 § Seguridad). Mismo issuer que valida la API.
  app.use(securityHeaders(new URL(webConfig.issuer).origin));

  app.get("/healthz", (c) => c.json({ status: "ok" as const }));
  // Público y antes de `/v1`: el CLI lo pide antes de tener token. Dar el issuer de la API
  // garantiza que el `iss` de los tokens del device flow es el que la API acepta.
  app.get("/v1/cli/config", (c) =>
    c.json({ issuer: cliConfig.issuer, clientId: cliConfig.clientId }),
  );
  // Público: la SPA lo pide al cargar, antes de tener sesión (P2.1a).
  app.get("/v1/web/config", (c) =>
    c.json({ issuer: webConfig.issuer, clientId: webConfig.clientId }),
  );
  // Distribución del CLI (D134): instaladores, `/downloads/*` y `GET /v1/cli/versions`, públicos.
  app.route("/", distribution.routes);
  // Webhooks de la GitHub App (09): sin sesión, autenticados por la firma HMAC.
  if (githubWebhooks) app.route("/webhooks/github", githubWebhooks);

  const v1 = new Hono<AuthenticatedEnv>();
  v1.use(requirePerson(identity.authenticate));
  v1.route("/me/devices", myDeviceRoutes(identity.devices));
  v1.route("/me/credentials/redmine", trackerKeyRoutes(identity.trackerKeys));
  // «Horas», su selector y el contexto activo (P2.4a1): de la persona autenticada.
  v1.route("/me/timesheets", timesheets.routes.timesheets);
  v1.route("/me/assign-targets", timesheets.routes.assignTargets);
  v1.route("/me/active-context", timesheets.routes.activeContext);
  v1.route("/me/context", reporting.routes.context);
  v1.route("/work-calendar", timesheets.routes.workCalendar);
  v1.route("/me", meRoutes(identity.menuCounters, identity.onboarding));
  v1.route("/devices", deviceRoutes(identity.devices));
  v1.route("/ingest", usage.routes);
  // Dashboards (09 § Dashboards): todos; `personId` de otra persona, solo manager (D92).
  v1.route("/dashboards", reporting.routes.dashboards);
  // Ficha de la issue (P3.4a): todos; nombres de otras personas solo para managers (D92).
  v1.route("/work-items", reporting.routes.workItems);
  // Catálogo (manager): modelos y suscripciones (P2.1b), clientes, proyectos y Redmine (P2.3a).
  for (const path of [
    "/model-aliases",
    "/models",
    "/subscriptions",
    "/clients",
    "/projects",
    "/redmine",
    "/catalog",
    "/periods",
    "/reports",
  ]) {
    v1.use(path, requireManager);
    v1.use(`${path}/*`, requireManager);
  }
  v1.route("/model-aliases", pricing.routes.modelAliases);
  v1.route("/models", pricing.routes.models);
  v1.route("/subscriptions", pricing.routes.subscriptions);
  v1.route("/clients", catalog.routes.clients);
  v1.route("/projects", catalog.routes.projects);
  v1.route("/redmine/candidates", catalog.routes.candidates);
  v1.route("/catalog/redmine-sync", catalog.routes.sync);
  // Cierre de mes (manager, D50, D192–D196).
  v1.route("/periods", periods);
  // Informe de cliente (manager, D49): JSON para la vista previa y Excel.
  v1.route("/reports", reporting.routes.reports);
  // Salud (manager, D105): el informe y las peticiones de relectura (D104, D170).
  v1.use("/admin/*", requireManager);
  v1.route("/admin/health", reporting.routes.health);
  v1.route("/admin/resync-requests", resyncRoutes(identity.team));
  app.route("/v1", v1);
  // La SPA, la última: lo que no es de la API ni de la distribución es una ruta suya.
  if (spa) app.route("/", spaRoutes(spa));

  app.notFound((c) => problem(c, 404, "No encontrado"));
  app.onError((error, c) => {
    c.var.log?.error({ err: error }, "unhandled error");
    return problem(c, 500, "Error interno");
  });
  return app;
};
