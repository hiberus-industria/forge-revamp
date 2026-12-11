// Lecturas de Catálogo compartidas por sus hojas: una sola clave de caché por recurso.
import { type QueryClient, useQuery } from "@tanstack/react-query";
import { ApiError, unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";

export const KEYS = {
  clients: ["clients"],
  projects: ["projects"],
  candidates: ["redmine-candidates"],
} as const;

export const useClients = () => {
  const { api } = useApp();
  return useQuery({
    queryKey: KEYS.clients,
    queryFn: async () => unwrap(await api.GET("/v1/clients")).items,
  });
};

export const useProjects = () => {
  const { api } = useApp();
  return useQuery({
    queryKey: KEYS.projects,
    queryFn: async () => unwrap(await api.GET("/v1/projects")).items,
  });
};

export const useCandidates = (refetchInterval: number | false = false) => {
  const { api } = useApp();
  return useQuery({
    queryKey: KEYS.candidates,
    queryFn: async () => unwrap(await api.GET("/v1/redmine/candidates")),
    refetchInterval,
  });
};

/** Tras cambiar el catálogo: sus listas y el contador del menú (`/v1/me`). */
export const refreshCatalog = (queryClient: QueryClient) =>
  Promise.all(
    [KEYS.clients, KEYS.projects, KEYS.candidates, ["me"]].map((queryKey) =>
      queryClient.invalidateQueries({ queryKey }),
    ),
  );

/** El `detail` del problema si lo hay; si no, un texto genérico. */
export const problemText = (error: unknown, fallback: string): string =>
  error instanceof ApiError
    ? (error.problem?.detail ?? error.problem?.title ?? fallback)
    : fallback;

export const statusOf = (error: unknown): number | null =>
  error instanceof ApiError ? error.status : null;
