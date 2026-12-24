// Lecturas de los meses y sus informes que comparten Cierre de mes, Informe y Catálogo: una sola
// clave de caché por recurso.
import { useQueries, useQuery } from "@tanstack/react-query";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import type { Client } from "./catalog-model.ts";
import { fetchReport } from "./report-model.ts";

export const PERIODS = ["periods"] as const;

export const usePeriods = () => {
  const { api } = useApp();
  return useQuery({
    queryKey: PERIODS,
    queryFn: async () => unwrap(await api.GET("/v1/periods")).items,
  });
};

/** Lo que bloquea y lo que cuesta un mes; sin mes, no se pide. */
export const useChecklist = (period: string | null) => {
  const { api } = useApp();
  return useQuery({
    queryKey: [...PERIODS, period, "checklist"],
    queryFn: async () =>
      unwrap(
        await api.GET("/v1/periods/{period}/checklist", {
          params: { path: { period: period ?? "" } },
        }),
      ),
    enabled: period !== null,
  });
};

/** El informe del mes de cada cliente, en su orden; sin mes, no se piden. */
export const useClientReports = (clients: readonly Client[], period: string | undefined) => {
  const { api } = useApp();
  return useQueries({
    queries: clients.map((client) => ({
      queryKey: ["reports", client.id, period],
      queryFn: () => fetchReport(api, client.id, period ?? ""),
      enabled: !!period,
    })),
  });
};
