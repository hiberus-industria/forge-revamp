import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { cn } from "../lib/utils.ts";
import { type TargetOption, targetSections } from "../screens/timesheet-model.ts";
import { OptionList } from "./option-list.tsx";
import { field } from "./ui/input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";

const useDebounced = <T,>(value: T, ms: number): T => {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
};

/**
 * «Asignar…» (05 § Revisión diaria): al abrirlo, las tareas e issues usadas estos días y tus tareas
 * abiertas en Redmine; al escribir, busca por número o título.
 */
export function AssignPicker(props: {
  label: string;
  /** Qué se asigna, para el lector de pantalla: «Asignar main de picking a una tarea o issue». */
  ariaLabel: string;
  disabled?: boolean;
  busy?: boolean;
  onPick: (option: TargetOption) => void;
}) {
  const { api } = useApp();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const q = useDebounced(query.trim(), 200);
  const targets = useQuery({
    queryKey: ["assign-targets", q],
    queryFn: async () =>
      unwrap(await api.GET("/v1/me/assign-targets", { params: { query: q ? { q } : {} } })),
    enabled: open,
    staleTime: 60_000,
    placeholderData: (previous) => previous,
  });
  // Mientras se escribe o llega la búsqueda, la lista anterior no vale: Intro no debe asignar algo
  // que no es lo buscado.
  const stale = query.trim() !== q || targets.isPlaceholderData;
  const sections = targets.data && !stale ? targetSections(targets.data, q) : [];
  const status = targets.error
    ? "No se pudieron cargar las tareas."
    : !targets.data || stale
      ? "Buscando…"
      : sections.every((s) => s.options.length === 0)
        ? q
          ? "Nada con ese número o título en tus proyectos."
          : "Escribe para buscar una tarea o una issue."
        : undefined;
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setQuery("");
      }}
    >
      <PopoverTrigger
        aria-label={props.ariaLabel}
        disabled={props.disabled || props.busy}
        className={cn(field, "flex w-full cursor-pointer items-center justify-between gap-2")}
      >
        <span className="truncate">{props.busy ? "Asignando…" : props.label}</span>
        <ChevronDown aria-hidden className="size-4 flex-none text-graphite" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[420px]">
        <OptionList
          label="Tareas e issues"
          sections={sections}
          status={status}
          search={{ placeholder: "Busca por número o título", value: query, set: setQuery }}
          onPick={(option) => {
            setOpen(false);
            setQuery("");
            props.onPick(option);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
