import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  type RouteComponent,
} from "@tanstack/react-router";
import { useCurrentMe } from "./app-context.tsx";
import { AppShell, RootShell } from "./layout/app-shell.tsx";
import { isManager } from "./layout/navigation.ts";

/**
 * Rutas de 09 § Pantallas. Cada pantalla se carga al abrirla (lazy loading); el AppShell (menú y
 * `/v1/me`) va en el chunk principal.
 */
const screens = () => import("./screens/placeholders.tsx");
const lazy = (name: Exclude<keyof Awaited<ReturnType<typeof screens>>, "ManagerOnly">) =>
  lazyRouteComponent(screens, name);
const NotFound = lazyRouteComponent(screens, "NotFoundScreen");
const ManagerOnly = lazyRouteComponent(screens, "ManagerOnly");

/** Pantallas de Gestión que solo ve un manager (D63, D95): sin el rol, se explica sin enseñarlas. */
const managerOnly = (screen: string, Screen: RouteComponent): RouteComponent =>
  function ManagerScreen() {
    const me = useCurrentMe();
    return isManager(me) ? <Screen /> : <ManagerOnly screen={screen} />;
  };

// Una ruta que no existe se explica dentro de la app, con su menú.
const root = createRootRoute({
  component: RootShell,
  notFoundComponent: () => (
    <AppShell>
      <NotFound />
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

const appRoutes = app.addChildren([
  route(
    "/",
    lazyRouteComponent(() => import("./screens/home.tsx"), "HomeScreen"),
  ),
  route("/work-items", lazy("IssuesScreen")),
  route("/work-items/$id", lazy("WorkItemScreen")),
  route("/team", lazy("TeamScreen")),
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
  route("/projects", lazy("ProjectsScreen")),
  route("/period-close", managerOnly("Cierre de mes", lazy("PeriodCloseScreen"))),
  route("/reports", managerOnly("Informe de cliente", lazy("ReportsScreen"))),
  route(
    "/catalog",
    managerOnly(
      "Catálogo",
      lazyRouteComponent(() => import("./screens/catalog.tsx"), "CatalogScreen"),
    ),
  ),
  route(
    "/health",
    managerOnly(
      "Salud",
      lazyRouteComponent(() => import("./screens/health.tsx"), "HealthScreen"),
    ),
  ),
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
