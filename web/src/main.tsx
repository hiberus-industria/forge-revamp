import "./styles.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ApiError, createApi } from "./api/client.ts";
import { AppContextProvider } from "./app-context.tsx";
import { type SessionError, startSession } from "./auth/session.ts";
import { Button } from "./components/ui/button.tsx";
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
    <main className="mx-auto flex min-h-svh max-w-[520px] flex-col justify-center px-6 py-16">
      <p className="type-brand">forge</p>
      <h1 className="type-headline mt-6">No se ha podido entrar</h1>
      <p className="mt-1.5 text-graphite">{why}</p>
      <p className="mt-5">
        <Button asChild variant="primary">
          <a href="/">Volver a entrar</a>
        </Button>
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
