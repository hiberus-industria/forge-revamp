import { useQuery } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext } from "react";
import { type Api, type Me, unwrap } from "./api/client.ts";
import type { Session } from "./auth/session.ts";

interface AppContextValue {
  readonly api: Api;
  readonly session: Session;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppContextProvider(props: AppContextValue & { children: ReactNode }) {
  const { api, session, children } = props;
  return <AppContext value={{ api, session }}>{children}</AppContext>;
}

export const useApp = (): AppContextValue => {
  const value = useContext(AppContext);
  if (!value) throw new Error("useApp fuera de AppContextProvider");
  return value;
};

/**
 * `GET /v1/me`: la persona, sus roles, los contadores del menú y Primeros pasos. Se refresca cada
 * minuto, o cada `refetchInterval` ms mientras una pantalla espera algo (Primeros pasos).
 */
export const useMe = (refetchInterval = 60_000) => {
  const { api } = useApp();
  return useQuery<Me>({
    queryKey: ["me"],
    queryFn: async () => unwrap(await api.GET("/v1/me")),
    refetchInterval,
  });
};

/** La persona ya cargada: solo dentro del `AppShell`, que no pinta las pantallas sin ella. */
export const useCurrentMe = (): Me => {
  const { data } = useMe();
  if (!data) throw new Error("useCurrentMe antes de cargar /v1/me");
  return data;
};
