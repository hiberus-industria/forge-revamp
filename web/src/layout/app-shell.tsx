import { Link, Navigate, Outlet, useRouterState } from "@tanstack/react-router";
import {
  Activity,
  CalendarCheck,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Clock,
  FolderKanban,
  Library,
  LogOut,
  Monitor,
  Moon,
  NotebookPen,
  Settings,
  Sun,
  SunMoon,
  Users,
} from "lucide-react";
import { type ComponentType, type ReactNode, useEffect } from "react";
import { frameState } from "../api/reading.ts";
import { useApp, useCurrentMe, useMe } from "../app-context.tsx";
import { Empty, PageHeader, Section } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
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
import { setTheme, type Theme, useTheme } from "../hooks/use-theme.ts";
import { CommandPalette } from "./command-palette.tsx";
import { isActive, type NavGroup, type NavItem, navigation } from "./navigation.ts";
import { SlotsProvider } from "./slots.tsx";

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
  <Link
    to="/"
    search={{}}
    aria-label="Forge"
    className="type-brand -ml-2 inline-flex h-9 min-w-9 items-center rounded-md px-2 no-underline pointer-coarse:h-11"
  >
    f<span className="group-data-[state=collapsed]:hidden">orge</span>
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

const THEMES = [
  { id: "light", label: "Claro", icon: Sun },
  { id: "dark", label: "Oscuro", icon: Moon },
  { id: "system", label: "Sistema", icon: Monitor },
] as const;

/** «Tema» del menú de la persona: el submenú del ejemplo de shadcn/ui (D210). */
function ThemeMenu() {
  const theme = useTheme();
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <SunMoon aria-hidden />
        Tema
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup value={theme} onValueChange={(id) => setTheme(id as Theme)}>
          {THEMES.map(({ id, label, icon: Icon }) => (
            // Elegir no cierra el menú: se ve el efecto y se puede probar otro.
            <DropdownMenuRadioItem key={id} value={id} onSelect={(e) => e.preventDefault()}>
              <span className="flex items-center gap-2.5">
                <Icon aria-hidden className="size-4 text-graphite" />
                {label}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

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
        <Brand />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <CommandPalette groups={props.groups} />
        </SidebarGroup>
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
            {/* En el móvil, estrecho: a su lado tiene que caber el submenú. */}
            <DropdownMenuContent side="top" align="start" className="max-w-72 max-md:w-48">
              <p className="type-caption wrap-anywhere px-2.5 py-1.5 text-graphite">
                {props.email}
              </p>
              <DropdownMenuSeparator />
              <ThemeMenu />
              <DropdownMenuSeparator />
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

/** El marco: menú, barra y página, siempre en el mismo sitio. */
export function Frame(props: {
  sidebar?: ReactNode;
  /** Dónde se está: el nombre de la pantalla o, en un detalle, el enlace a su lista. */
  place?: ReactNode;
  children: ReactNode;
}) {
  return (
    <TooltipProvider delayDuration={250}>
      <SlotsProvider>
        {(refs) => (
          <SidebarProvider>
            {props.sidebar}
            <div className="flex min-w-0 flex-1 flex-col">
              {props.place ? (
                <div
                  data-slot="bar"
                  className="sticky top-0 z-30 flex h-14 flex-none items-center gap-2 border-b border-rule bg-paper px-2 md:px-8"
                >
                  <SidebarTrigger className="md:-ml-3" />
                  <span aria-hidden className="h-4 w-px bg-rule max-md:hidden" />
                  <div ref={refs.bar} className="flex min-w-0 flex-1 items-center gap-2 md:pl-1">
                    {props.place}
                  </div>
                </div>
              ) : null}
              <main className="min-w-0 flex-1 print:p-0">
                {/* Todas las pantallas miden lo mismo. Los cortes de cada una miden esta columna. */}
                <div className="@container mx-auto w-full max-w-[1424px] px-4 pt-5 pb-24 md:px-8 md:pt-6 print:max-w-none print:p-0">
                  <div className="flex flex-col gap-5">{props.children}</div>
                </div>
              </main>
              <div
                ref={refs.float}
                className="pointer-events-none fixed right-0 bottom-5 left-(--sidebar) z-30 flex justify-center px-4 transition-[left] duration-200 print:hidden"
              />
            </div>
            <Toaster />
          </SidebarProvider>
        )}
      </SlotsProvider>
    </TooltipProvider>
  );
}

/** Sin `/v1/me`, o sin acceso, no hay menú: se explica qué pasó y cómo seguir. */
function MeFailed(props: { forbidden: boolean; onRetry: () => void; onSignOut: () => void }) {
  const { forbidden } = props;
  return (
    <Frame>
      <PageHeader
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
    </Frame>
  );
}

/**
 * Raíz: sin `/v1/me` no se pinta ninguna pantalla; ya cargado, que falle al refrescarse no quita la
 * que hay (D220). Debajo, la app con su menú (`AppShell`) o
 * Primeros pasos, que tiene ruta propia y lista sus pasos en la columna (D95).
 */
export function RootShell() {
  const { session } = useApp();
  const me = useMe();
  const signOut = () => void session.signOut();
  const state = frameState(me);
  // Mientras llega /v1/me no se pinta nada: nada se anima al cargar (DESIGN.md › Motion).
  if (state === "loading") return null;
  if (state === "ready") return <Outlet />;
  return (
    <MeFailed
      forbidden={state === "no_access"}
      onRetry={() => void me.refetch()}
      onSignOut={signOut}
    />
  );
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
    <Frame
      sidebar={
        <AppSidebar
          groups={groups}
          name={me.name}
          email={me.email}
          onSignOut={() => void session.signOut()}
        />
      }
      place={<Place item={place} here={pathname} />}
    >
      {props.children ?? <Outlet />}
    </Frame>
  );
}

/** El nombre de la sección; en un detalle, el enlace de vuelta a su lista. */
function Place(props: { item: NavItem | undefined; here: string }) {
  const { item, here } = props;
  if (!item) return <span className="font-strong">Forge</span>;
  return item.to === here ? (
    <span className="flex-none font-strong">{item.label}</span>
  ) : (
    <>
      <Link
        to={item.to}
        className="flex flex-none items-center gap-1 text-graphite no-underline hover:text-ink"
      >
        <ChevronLeft aria-hidden className="size-4 md:hidden" />
        {item.label}
      </Link>
      <ChevronRight aria-hidden className="size-4 flex-none text-graphite max-md:hidden" />
    </>
  );
}
