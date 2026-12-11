import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  type RouteComponent,
} from "@tanstack/react-router";
import { useCurrentMe } from "./app-context.tsx";
import { AppShell } from "./layout/app-shell.tsx";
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

const root = createRootRoute({ component: AppShell, notFoundComponent: NotFound });

const route = <TPath extends string>(path: TPath, component: RouteComponent) =>
  createRoute({ getParentRoute: () => root, path, component });

const routeTree = root.addChildren([
  route(
    "/",
    lazyRouteComponent(() => import("./screens/home.tsx"), "HomeScreen"),
  ),
  route("/onboarding", lazy("OnboardingScreen")),
  route("/work-items", lazy("IssuesScreen")),
  route("/work-items/$id", lazy("WorkItemScreen")),
  route("/team", lazy("TeamScreen")),
  route("/timesheet", lazy("TimesheetScreen")),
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
  route("/health", managerOnly("Salud", lazy("HealthScreen"))),
  route("/settings", lazy("SettingsScreen")),
]);

export const router = createRouter({ routeTree, defaultPreload: "intent" });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
