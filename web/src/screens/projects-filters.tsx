import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { FilterBar } from "../components/filters.tsx";
import { Segmented } from "../components/ui/segmented.tsx";
import { madridDate } from "../locale.ts";
import {
  type AmountMode,
  type PeriodFilter,
  periodOptions,
  periodQuery,
} from "./projects-model.ts";

/** Filtros de Proyectos y de la ficha de un proyecto en la URL (router.tsx). */
export interface ProjectsSearch {
  readonly period?: "previous" | "quarter";
  readonly mode?: "api";
}

const filters = (search: ProjectsSearch) => ({
  period: (search.period ?? "month") as PeriodFilter,
  mode: (search.mode ?? "cost") as AmountMode,
});

/** El área en el periodo de la URL: la lista y la ficha leen lo mismo. */
export const useProjects = () => {
  const { api } = useApp();
  const search = useSearch({ strict: false }) as ProjectsSearch;
  const { period: filter, mode } = filters(search);
  const period = periodQuery(filter, madridDate(new Date()));
  const dashboard = useQuery({
    queryKey: ["dashboards", "projects", period, mode],
    queryFn: async () =>
      unwrap(await api.GET("/v1/dashboards/projects", { params: { query: { period, mode } } })),
    placeholderData: (previous) => previous,
  });
  return { search, dashboard };
};

export function ProjectsFilters() {
  const search = useSearch({ strict: false }) as ProjectsSearch;
  const go = useNavigate();
  const { period, mode } = filters(search);
  const set = (next: { [K in keyof ProjectsSearch]?: ProjectsSearch[K] | undefined }) =>
    void go({
      to: ".",
      search: Object.fromEntries(
        Object.entries({ ...search, ...next }).filter(([, v]) => v !== undefined),
      ),
      resetScroll: false,
    });
  return (
    <FilterBar>
      <Segmented
        label="Periodo"
        value={period}
        options={periodOptions(madridDate(new Date()))}
        onChange={(id) => set({ period: id === "month" ? undefined : id })}
      />
      <Segmented
        label="Cifra"
        value={mode}
        options={[
          { id: "cost", label: "Coste" },
          { id: "api", label: "Tarifa API" },
        ]}
        onChange={(id) => set({ mode: id === "api" ? id : undefined })}
      />
    </FilterBar>
  );
}
