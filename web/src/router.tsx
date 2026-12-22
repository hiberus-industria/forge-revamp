import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  type RouteComponent,
} from "@tanstack/react-router";
import { type ComponentType, lazy, Suspense } from "react";
import { useCurrentMe } from "./app-context.tsx";
import { AppShell, RootShell } from "./layout/app-shell.tsx";
import { isManager } from "./layout/navigation.ts";
import { ManagerOnly, NotFoundScreen } from "./screens/placeholders.tsx";
import type { ProjectsSearch } from "./screens/projects-filters.tsx";
import type { ReportsSearch } from "./screens/report.tsx";
import type { TeamSearch } from "./screens/team.tsx";

// Rutas de 09 § Pantallas. Cada pantalla se carga al abrirla (lazy loading); el AppShell (menú y
// `/v1/me`) va en el chunk principal.

// Las pantallas de Gestión se pintan dentro de `ManagerScreen` y no como `component` de su ruta:
// `lazyRouteComponent` solo sabe suspender ahí (fuera, React avisa de un `use()` a medias).
const PeriodClose = lazy(async () => ({
  default: (await import("./screens/period-close.tsx")).PeriodCloseScreen,
}));
const Reports = lazy(async () => ({
  default: (await import("./screens/report.tsx")).ReportsScreen,
}));
const Catalog = lazy(async () => ({
  default: (await import("./screens/catalog.tsx")).CatalogScreen,
}));
const Health = lazy(async () => ({
  default: (await import("./screens/health.tsx")).HealthScreen,
}));

/** Pantallas de Gestión que solo ve un manager (D63, D95): sin el rol, se explica sin enseñarlas. */
function ManagerScreen({ name, screen: Screen }: { name: string; screen: ComponentType }) {
  const me = useCurrentMe();
  if (!isManager(me)) return <ManagerOnly screen={name} />;
  return (
    <Suspense fallback={null}>
      <Screen />
    </Suspense>
  );
}

// Una ruta que no existe se explica dentro de la app, con su menú.
const root = createRootRoute({
  component: RootShell,
  notFoundComponent: () => (
    <AppShell>
      <NotFoundScreen />
    </AppShell>
  ),
});

/** Las pantallas de la app, con su menú; Primeros pasos va aparte, con su columna de pasos. */
const app = createRoute({
  getParentRoute: () => root,
  id: "app",
  component: () => <AppShell />,
});

const onboarding = createRoute({
  getParentRoute: () => root,
  path: "/onboarding",
  component: lazyRouteComponent(() => import("./screens/onboarding.tsx"), "OnboardingScreen"),
});

const route = <TPath extends string>(path: TPath, component: RouteComponent) =>
  createRoute({ getParentRoute: () => app, path, component });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** Periodo y cifra de Proyectos y de la ficha de uno; sin ellos, el mes en curso y coste. */
const projectsSearch = (search: Record<string, unknown>): ProjectsSearch => ({
  ...(search.period === "previous" || search.period === "quarter" ? { period: search.period } : {}),
  ...(search.mode === "api" ? { mode: "api" as const } : {}),
});

const appRoutes = app.addChildren([
  createRoute({
    getParentRoute: () => app,
    path: "/",
    // `?person=<id>`: la semana de otra persona, solo para managers (D92).
    validateSearch: (search: Record<string, unknown>): { person?: string } => {
      const person = text(search.person);
      return person && UUID.test(person) ? { person } : {};
    },
    component: lazyRouteComponent(() => import("./screens/home.tsx"), "HomeScreen"),
  }),
  createRoute({
    getParentRoute: () => app,
    path: "/work-items",
    // Filtros de Issues en la URL: Mías / Todo el equipo, tipo («» = Sin tipo) y proyecto.
    validateSearch: (
      search: Record<string, unknown>,
    ): {
      scope?: "team";
      type?: string;
      project?: string;
      sort?: "cost" | "normal" | "sessions";
    } => {
      const type = text(search.type);
      const project = text(search.project);
      return {
        ...(search.scope === "team" ? { scope: "team" as const } : {}),
        ...(type !== undefined ? { type } : {}),
        ...(project && UUID.test(project) ? { project } : {}),
        ...(search.sort === "cost" || search.sort === "normal" || search.sort === "sessions"
          ? { sort: search.sort }
          : {}),
      };
    },
    component: lazyRouteComponent(() => import("./screens/issues.tsx"), "IssuesScreen"),
  }),
  route(
    "/work-items/$id",
    lazyRouteComponent(() => import("./screens/work-item.tsx"), "WorkItemScreen"),
  ),
  createRoute({
    getParentRoute: () => app,
    path: "/team",
    // Periodo, cliente, herramienta y, a un manager, persona (D92); sin ellos, 3 meses y todos.
    validateSearch: (search: Record<string, unknown>): TeamSearch => {
      const client = text(search.client);
      const tool = text(search.tool);
      const person = text(search.person);
      return {
        ...(search.period === "month" || search.period === "half" ? { period: search.period } : {}),
        ...(client && UUID.test(client) ? { client } : {}),
        ...(tool && /^[a-z0-9_]{1,40}$/.test(tool) ? { tool } : {}),
        ...(person && UUID.test(person) ? { person } : {}),
      };
    },
    component: lazyRouteComponent(() => import("./screens/team.tsx"), "TeamScreen"),
  }),
  createRoute({
    getParentRoute: () => app,
    path: "/timesheet",
    // `?day=AAAA-MM-DD`: el día que se abre (Tu trabajo enlaza al día pendiente).
    validateSearch: (search: Record<string, unknown>): { day?: string } =>
      typeof search.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(search.day)
        ? { day: search.day }
        : {},
    component: lazyRouteComponent(() => import("./screens/timesheet.tsx"), "TimesheetScreen"),
  }),
  createRoute({
    getParentRoute: () => app,
    path: "/projects",
    validateSearch: projectsSearch,
    component: lazyRouteComponent(() => import("./screens/projects.tsx"), "ProjectsScreen"),
  }),
  createRoute({
    getParentRoute: () => app,
    path: "/projects/$id",
    validateSearch: projectsSearch,
    component: lazyRouteComponent(() => import("./screens/project.tsx"), "ProjectScreen"),
  }),
  route("/period-close", () => <ManagerScreen name="Cierre de mes" screen={PeriodClose} />),
  createRoute({
    getParentRoute: () => app,
    path: "/reports",
    // Cliente, mes y nivel de detalle en la URL: Cierre de mes y Proyectos enlazan a uno concreto.
    validateSearch: (search: Record<string, unknown>): ReportsSearch => {
      const client = text(search.client);
      const period = text(search.period);
      const level = text(search.level);
      return {
        ...(client && UUID.test(client) ? { client } : {}),
        ...(period && /^\d{4}-\d{2}$/.test(period) ? { period } : {}),
        ...(level === "projects" || level === "tasks" || level === "prs" ? { level } : {}),
      };
    },
    component: () => <ManagerScreen name="Informe de cliente" screen={Reports} />,
  }),
  route("/catalog", () => <ManagerScreen name="Catálogo" screen={Catalog} />),
  route("/health", () => <ManagerScreen name="Salud" screen={Health} />),
  createRoute({
    getParentRoute: () => app,
    path: "/settings",
    validateSearch: (
      search: Record<string, unknown>,
    ): { tab?: "account" | "devices" | "privacy" } =>
      search.tab === "account" || search.tab === "devices" || search.tab === "privacy"
        ? { tab: search.tab }
        : {},
    component: lazyRouteComponent(() => import("./screens/settings.tsx"), "SettingsScreen"),
  }),
]);

const routeTree = root.addChildren([appRoutes, onboarding]);

export const router = createRouter({ routeTree, defaultPreload: "intent" });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
