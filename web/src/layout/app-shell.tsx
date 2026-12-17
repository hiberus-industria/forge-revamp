import { Link, Navigate, Outlet, useRouterState } from "@tanstack/react-router";
import { ApiError } from "../api/client.ts";
import { useApp, useCurrentMe, useMe } from "../app-context.tsx";
import { EmptyState, PageHeader, Sheet } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { isActive, type NavGroup, navigation } from "./navigation.ts";

function Nav(props: { groups: readonly NavGroup[]; name: string; onSignOut: () => void }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return (
    <nav
      aria-label="Principal"
      className="flex flex-[0_0_240px] flex-col gap-7 px-6 py-9 @max-[760px]:sticky @max-[760px]:top-0 @max-[760px]:z-10 @max-[760px]:flex-[1_1_100%] @max-[760px]:flex-row @max-[760px]:items-center @max-[760px]:gap-5 @max-[760px]:overflow-x-auto @max-[760px]:bg-paper @max-[760px]:px-4 @max-[760px]:py-3 @max-[760px]:whitespace-nowrap @max-[760px]:[mask-image:linear-gradient(90deg,#000_82%,transparent)] @max-[760px]:[scrollbar-width:none]"
    >
      <Link to="/" className="type-brand no-underline @max-[760px]:mr-1 @max-[760px]:text-xl">
        forge
      </Link>
      {props.groups.map((group, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: los grupos son fijos y en orden fijo.
          key={index}
          className="flex flex-col gap-0.5 @max-[760px]:flex-row @max-[760px]:items-center @max-[760px]:gap-4"
        >
          {group.label ? (
            <span className="type-caption py-1 text-graphite @max-[760px]:hidden">
              {group.label}
            </span>
          ) : null}
          {group.items.map((item) => {
            const active = isActive(item, pathname);
            return (
              <Link
                key={item.to}
                to={item.to}
                aria-current={active ? "page" : undefined}
                className={`self-start py-1.5 no-underline @max-[760px]:py-2.5 ${active ? "font-strong" : ""}`}
              >
                <span className={active ? "highlight-label" : undefined}>{item.label}</span>
                {item.count ? (
                  <span className="pencil type-caption ml-2 text-red-pencil">{item.count}</span>
                ) : null}
              </Link>
            );
          })}
        </div>
      ))}
      <div className="type-caption mt-auto flex flex-col gap-1 text-graphite @max-[760px]:mt-0 @max-[760px]:flex-row @max-[760px]:gap-3">
        <span>{props.name}</span>
        <button
          type="button"
          onClick={props.onSignOut}
          className="cursor-pointer self-start border-0 bg-transparent p-0 text-left text-ink underline underline-offset-3"
        >
          Salir
        </button>
      </div>
    </nav>
  );
}

export function Frame(props: { children: React.ReactNode }) {
  return (
    <div className="@container flex min-h-screen flex-wrap content-start">{props.children}</div>
  );
}

export function Main(props: { children: React.ReactNode }) {
  return (
    <main className="min-w-0 max-w-[1200px] flex-[1_1_560px] px-14 pt-10 pb-16 @max-[760px]:px-4 @max-[760px]:pt-6 @max-[760px]:pb-12">
      {props.children}
    </main>
  );
}

/** Sin `/v1/me` no hay menú: se explica qué pasó y cómo seguir, en la misma anatomía. */
function MeFailed(props: { error: Error; onRetry: () => void; onSignOut: () => void }) {
  const forbidden = props.error instanceof ApiError && props.error.status === 403;
  return (
    <Frame>
      <Main>
        <PageHeader
          context="Forge"
          title={forbidden ? "Tu cuenta no tiene acceso a Forge." : "No se ha podido abrir Forge."}
        />
        <Sheet title={forbidden ? "Acceso" : "Servidor"}>
          {forbidden ? (
            <EmptyState
              message="Te falta el rol de Forge en Keycloak."
              why="Pide a quien gestiona Forge el rol forge-user (o forge-manager) y vuelve a entrar."
              action={<Button onClick={props.onSignOut}>Entrar con otra cuenta</Button>}
            />
          ) : (
            <EmptyState
              message="El servidor no responde."
              why="Tus dispositivos guardan el uso y lo enviarán cuando vuelva."
              action={<Button onClick={props.onRetry}>Reintentar</Button>}
            />
          )}
        </Sheet>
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
  if (!me.data) return <Frame>{null}</Frame>;
  return <Outlet />;
}

/**
 * La app con su menú. Primeros pasos se abre sola en el primer acceso de una persona sin
 * dispositivos conectados que no la pospuso (visual-direction § Primeros pasos, D169).
 */
export function AppShell(props: { children?: React.ReactNode }) {
  const { session } = useApp();
  const me = useCurrentMe();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // La semana de otra persona (`/?person=`, D92) no es el primer acceso de quien mira.
  const other = useRouterState({ select: (s) => "person" in s.location.search });
  const { steps, dismissed } = me.onboarding;
  if (pathname === "/" && !other && !steps.install && !dismissed)
    return <Navigate to="/onboarding" replace />;
  return (
    <Frame>
      <Nav groups={navigation(me)} name={me.name} onSignOut={() => void session.signOut()} />
      <Main>{props.children ?? <Outlet />}</Main>
    </Frame>
  );
}
