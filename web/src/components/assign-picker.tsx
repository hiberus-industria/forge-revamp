import { useQuery } from "@tanstack/react-query";
import { Popover } from "radix-ui";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { cn } from "../lib/utils.ts";
import { type TargetOption, targetSections } from "../screens/timesheet-model.ts";

const useDebounced = <T,>(value: T, ms: number): T => {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
};

/**
 * «Asignar a una tarea o issue…» (05 § Revisión diaria): al abrirlo, las tareas e issues usadas
 * estos días y tus tareas abiertas en Redmine; al escribir, busca por número o título. Con el
 * teclado: flechas para moverse, Intro para asignar y Esc para cerrar.
 */
export function AssignPicker(props: {
  label: string;
  /** Qué se asigna, para el lector de pantalla: «Asignar main de picking a una tarea o issue». */
  ariaLabel: string;
  disabled?: boolean;
  busy?: boolean;
  onPick: (option: TargetOption) => void;
  className?: string;
}) {
  const { api } = useApp();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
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
  const flat = sections.flatMap((s) => s.options);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const pick = (option: TargetOption | undefined) => {
    if (!option) return;
    setOpen(false);
    setQuery("");
    props.onPick(option);
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild disabled={props.disabled || props.busy}>
        <button
          type="button"
          aria-label={props.ariaLabel}
          className={cn(
            "flex h-10 w-full max-w-[320px] min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md bg-paper px-3 text-left text-ink shadow-[inset_0_0_0_1px_var(--rule)] disabled:cursor-not-allowed disabled:text-graphite",
            props.className,
          )}
        >
          <span className="truncate">{props.busy ? "Asignando…" : props.label}</span>
          <span aria-hidden className="text-graphite">
            ▾
          </span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={16}
          className="z-50 flex w-[440px] max-w-[calc(100vw-32px)] flex-col rounded-md bg-sheet p-2 text-ink shadow-[inset_0_0_0_1px_var(--rule)]"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).querySelector("input")?.focus();
          }}
        >
          <input
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={flat[active] ? `${listId}-${active}` : undefined}
            aria-label="Busca por número o título"
            placeholder="Número o título de la tarea o la issue"
            className="h-10 min-w-0 rounded-md bg-paper px-3 shadow-[inset_0_0_0_1px_var(--rule)]"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((i) => Math.min(flat.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                pick(flat[active]);
              }
            }}
          />
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label="Tareas e issues"
            className="mt-2 max-h-[320px] overflow-y-auto"
          >
            {targets.error ? (
              <p className="type-caption px-2 py-2 text-red-pencil">
                No se pudieron cargar las tareas.
              </p>
            ) : !targets.data || stale ? (
              <p className="type-caption px-2 py-2 text-graphite">
                {q || query ? "Buscando…" : "Cargando…"}
              </p>
            ) : flat.length === 0 ? (
              <p className="type-caption px-2 py-2 text-graphite">
                {q
                  ? "Nada con ese número o título en tus proyectos."
                  : "Aún no hay tareas recientes ni asignadas. Escribe para buscar."}
              </p>
            ) : (
              sections.map((section) => (
                <Fragment key={section.label}>
                  <p aria-hidden className="type-caption px-2 pt-2 pb-1 text-graphite">
                    {section.label}
                  </p>
                  {section.options.map((option) => {
                    const index = flat.indexOf(option);
                    return (
                      <div
                        key={option.key}
                        id={`${listId}-${index}`}
                        data-index={index}
                        role="option"
                        aria-selected={index === active}
                        tabIndex={-1}
                        onMouseEnter={() => setActive(index)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => pick(option)}
                        onKeyDown={() => {}}
                        className={cn(
                          "flex cursor-pointer flex-col rounded-sm px-2 py-1.5",
                          index === active && "bg-highlighter-soft",
                        )}
                      >
                        <span className="truncate">{option.title}</span>
                        <span className="type-caption truncate text-graphite">{option.meta}</span>
                        {option.warning ? (
                          <span className="type-caption pencil-red">
                            {option.warning}. El uso seguirá «Sin tarea».
                          </span>
                        ) : null}
                      </div>
                    );
                  })}
                </Fragment>
              ))
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
