import { Link, Navigate, Outlet, useRouterState } from "@tanstack/react-router";
import {
  Activity,
  CalendarCheck,
  CircleDot,
  Clock,
  FolderKanban,
  Library,
  LogOut,
  NotebookPen,
  Settings,
  Users,
} from "lucide-react";
import { type ComponentType, type ReactNode, useEffect } from "react";
import { ApiError } from "../api/client.ts";
import { useApp, useCurrentMe, useMe } from "../app-context.tsx";
import { Empty, PageHeader, Section } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.tsx";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "../components/ui/sidebar.tsx";
import { Toaster } from "../components/ui/toast.tsx";
import { TooltipProvider } from "../components/ui/tooltip.tsx";
import { isActive, type NavGroup, type NavItem, navigation } from "./navigation.ts";

const ICONS: Record<string, ComponentType<{ "aria-hidden": boolean }>> = {
  "/": NotebookPen,
  "/work-items": CircleDot,
  "/team": Users,
  "/timesheet": Clock,
  "/projects": FolderKanban,
  "/period-close": CalendarCheck,
  "/catalog": Library,
  "/health": Activity,
  "/settings": Settings,
};

export const Brand = () => (
  <Link to="/" search={{}} className="type-brand rounded-sm no-underline">
    forge
  </Link>
);

/** En móvil, elegir una pantalla cierra el menú. */
function useCloseOnNavigate() {
  const { setOpenMobile } = useSidebar();
  const place = useRouterState({ select: (s) => s.location.href });
  // biome-ignore lint/correctness/useExhaustiveDependencies: se cierra solo al cambiar de sitio.
  useEffect(() => setOpenMobile(false), [place]);
}

function Entry(props: { item: NavItem; active: boolean }) {
  const { item, active } = props;
  const Icon = ICONS[item.to] ?? CircleDot;
  return (
    <SidebarItem
      icon={<Icon aria-hidden />}
      label={item.label}
      active={active}
      count={item.count}
      countLabel={item.countLabel ?? undefined}
    >
      <Link to={item.to} aria-current={active ? "page" : undefined} />
    </SidebarItem>
  );
}

const initials = (name: string): string =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w.charAt(0))
    .join("")
    .toUpperCase();

function AppSidebar(props: {
  groups: readonly NavGroup[];
  name: string;
  email: string;
  onSignOut: () => void;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useCloseOnNavigate();
  const main = props.groups.slice(0, -1);
  const last = props.groups.at(-1);
  return (
    <Sidebar label="Principal">
      <SidebarHeader>
        <span className="px-2 group-data-[state=collapsed]:hidden">
          <Brand />
        </span>
        <SidebarTrigger className="max-md:hidden" />
      </SidebarHeader>
      <SidebarContent>
        {main.map((g) => (
          <SidebarGroup key={g.label ?? "work"} label={g.label}>
            {g.items.map((item) => (
              <Entry key={item.to} item={item} active={isActive(item, pathname)} />
            ))}
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter>
        <SidebarGroup>
          {last?.items.map((item) => (
            <Entry key={item.to} item={item} active={isActive(item, pathname)} />
          ))}
          <DropdownMenu>
            <SidebarItem
              icon={
                <span
                  aria-hidden
                  className="type-tick -ml-0.5 flex size-[22px] flex-none items-center justify-center rounded-sm bg-ink font-strong text-on-ink"
                >
                  {initials(props.name)}
                </span>
              }
              label={props.name}
            >
              <DropdownMenuTrigger />
            </SidebarItem>
            <DropdownMenuContent side="top" align="start">
              <p className="type-caption truncate px-2.5 py-1.5 text-graphite">{props.email}</p>
              <DropdownMenuItem onSelect={props.onSignOut}>
                <LogOut aria-hidden />
                Salir
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarGroup>
      </SidebarFooter>
    </Sidebar>
  );
}

/** Barra de móvil: abrir el menú y dónde se está. */
export function MobileBar(props: { place: string }) {
  return (
    <div
      data-slot="mobile-bar"
      className="sticky top-0 z-30 flex h-13 items-center gap-1 border-b border-rule bg-paper px-1.5 md:hidden"
    >
      <SidebarTrigger />
      <span className="truncate font-strong">{props.place}</span>
    </div>
  );
}

/** El marco: menú y página. */
export function Frame(props: { children: ReactNode }) {
  return (
    <TooltipProvider delayDuration={250}>
      <SidebarProvider>{props.children}</SidebarProvider>
      <Toaster />
    </TooltipProvider>
  );
}

/** La página: una columna centrada con 24 px entre bloques. Los cortes de cada pantalla la miden. */
export function Main(props: { children: ReactNode }) {
  return (
    <main className="min-w-0 flex-1 print:p-0">
      <div className="@container mx-auto w-full max-w-[1424px] px-4 pt-5 pb-12 md:px-8 md:pt-8 print:max-w-none print:p-0">
        <div className="flex flex-col gap-6">{props.children}</div>
      </div>
    </main>
  );
}

/** Sin `/v1/me` no hay menú: se explica qué pasó y cómo seguir. */
function MeFailed(props: { error: Error; onRetry: () => void; onSignOut: () => void }) {
  const forbidden = props.error instanceof ApiError && props.error.status === 403;
  return (
    <Frame>
      <Main>
        <PageHeader
          context="Forge"
          title={forbidden ? "Tu cuenta no tiene acceso a Forge" : "El servidor no responde"}
        />
        <Section title={forbidden ? "Acceso" : "Servidor"}>
          {forbidden ? (
            <Empty
              message="Pide a quien gestiona Forge el rol forge-user y vuelve a entrar."
              action={<Button onClick={props.onSignOut}>Entrar con otra cuenta</Button>}
            />
          ) : (
            <Empty
              message="Tus dispositivos guardan el uso y lo enviarán cuando vuelva."
              action={<Button onClick={props.onRetry}>Reintentar</Button>}
            />
          )}
        </Section>
      </Main>
    </Frame>
  );
}

/**
 * Raíz: sin `/v1/me` no se pinta ninguna pantalla. Debajo, la app con su menú (`AppShell`) o
 * Primeros pasos, que tiene ruta propia y lista sus pasos en la columna (D95).
 */
export function RootShell() {
  const { session } = useApp();
  const me = useMe();
  const signOut = () => void session.signOut();
  if (me.error)
    return <MeFailed error={me.error} onRetry={() => void me.refetch()} onSignOut={signOut} />;
  // Mientras llega /v1/me no se pinta nada: nada se anima al cargar (DESIGN.md › Motion).
  if (!me.data) return null;
  return <Outlet />;
}

/**
 * La app con su menú. Primeros pasos se abre sola en el primer acceso de una persona sin
 * dispositivos conectados que no la pospuso (visual-direction § Primeros pasos, D169).
 */
export function AppShell(props: { children?: ReactNode }) {
  const { session } = useApp();
  const me = useCurrentMe();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // La semana de otra persona (`/?person=`, D92) no es el primer acceso de quien mira.
  const other = useRouterState({ select: (s) => "person" in s.location.search });
  const { steps, dismissed } = me.onboarding;
  if (pathname === "/" && !other && !steps.install && !dismissed)
    return <Navigate to="/onboarding" replace />;
  const groups = navigation(me);
  const place = groups.flatMap((g) => g.items).find((i) => isActive(i, pathname));
  return (
    <Frame>
      <AppSidebar
        groups={groups}
        name={me.name}
        email={me.email}
        onSignOut={() => void session.signOut()}
      />
      <MobileBar place={place?.label ?? "Forge"} />
      <Main>{props.children ?? <Outlet />}</Main>
    </Frame>
  );
}
