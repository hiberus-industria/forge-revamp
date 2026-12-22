import { useQuery } from "@tanstack/react-query";
import { FolderInput } from "lucide-react";
import { useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { type TargetOption, targetSections } from "../screens/timesheet-model.ts";
import { Picker, useDebounced } from "./picker.tsx";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandStatus,
} from "./ui/command.tsx";

/**
 * «Asignar a…» (05 § Revisión diaria): al abrirlo, las tareas e issues usadas estos días y tus tareas
 * abiertas en Redmine; al escribir, busca por número o título.
 */
export function AssignPicker(props: {
  label: string;
  ariaLabel?: string;
  disabled?: boolean;
  onPick: (option: TargetOption) => void;
}) {
  return (
    <Picker
      label={props.label}
      ariaLabel={props.ariaLabel}
      disabled={props.disabled ?? false}
      icon={<FolderInput aria-hidden />}
    >
      {(close) => (
        <Targets
          onPick={(option) => {
            close();
            props.onPick(option);
          }}
        />
      )}
    </Picker>
  );
}

function Targets(props: { onPick: (option: TargetOption) => void }) {
  const { api } = useApp();
  const [query, setQuery] = useState("");
  const q = useDebounced(query.trim(), 200);
  const targets = useQuery({
    queryKey: ["assign-targets", q],
    queryFn: async () =>
      unwrap(await api.GET("/v1/me/assign-targets", { params: { query: q ? { q } : {} } })),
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
        : null;
  return (
    <Command label="Tareas e issues" shouldFilter={false}>
      <CommandInput
        autoFocus
        placeholder="Busca por número o título"
        value={query}
        onValueChange={setQuery}
      />
      <CommandList label="Tareas e issues">
        {status ? <CommandStatus>{status}</CommandStatus> : null}
        {sections.map((s) => (
          <CommandGroup key={s.label} heading={s.label}>
            {s.options.map((o) => (
              <CommandItem key={o.key} value={o.key} onSelect={() => props.onPick(o)}>
                <span className="line-clamp-1">{o.title}</span>
                <span className="type-caption line-clamp-1 text-graphite">{o.meta}</span>
                {o.warning ? (
                  <span className="type-caption block text-red-pencil">{o.warning}</span>
                ) : null}
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    </Command>
  );
}
