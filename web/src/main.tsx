import "./styles.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ApiError, createApi } from "./api/client.ts";
import { AppContextProvider } from "./app-context.tsx";
import { type SessionError, startSession } from "./auth/session.ts";
import { router } from "./router.tsx";

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Falta #root en index.html");
const root = createRoot(rootElement);

/** Sin sesión no hay menú: el fallo se explica con la anatomía mínima (sin hoja de estilos rota). */
function SignInFailed(props: { error: SessionError }) {
  const why =
    props.error.kind === "config_unavailable"
      ? "El servidor de Forge no responde. Prueba de nuevo en un momento."
      : "Keycloak no ha completado el acceso. Vuelve a intentarlo.";
  return (
    <main className="max-w-[760px] px-14 pt-10 pb-16">
      <p className="type-caption mb-2 text-graphite">Forge</p>
      <h1 className="type-display">No se ha podido entrar.</h1>
      <p className="type-lead mt-3">{why}</p>
      <p className="mt-8">
        <a
          href="/"
          className="inline-flex h-10 items-center rounded-md px-4 font-strong no-underline shadow-[inset_0_0_0_1px_var(--rule)]"
        >
          Volver a entrar
        </a>
      </p>
    </main>
  );
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Un 401 o 403 no mejora reintentando: el 401 ya devuelve al login.
      retry: (failures, error) =>
        !(error instanceof ApiError && error.status < 500) && failures < 2,
      staleTime: 30_000,
    },
  },
});

void startSession().then((start) => {
  if (start.kind === "redirecting") return;
  if (start.kind === "failed") {
    root.render(<SignInFailed error={start.error} />);
    return;
  }
  const api = createApi(start.session);
  root.render(
    <StrictMode>
      <AppContextProvider api={api} session={start.session}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AppContextProvider>
    </StrictMode>,
  );
});
