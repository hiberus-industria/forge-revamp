import { ChevronDown, ListFilter, X } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { cn } from "../lib/utils.ts";
import { type Option, OptionList } from "./option-list.tsx";
import { Button } from "./ui/button.tsx";
import { Field } from "./ui/input.tsx";
import { NativeSelect } from "./ui/native-select.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";
import { Sheet, SheetClose, SheetContent } from "./ui/sheet.tsx";

/** Un filtro de una lista: `value` sin definir = sin filtrar. */
export interface FacetSpec {
  /** «Cliente»: lo que dice sin elegir. */
  readonly label: string;
  /** «Todos los clientes». */
  readonly all: string;
  readonly value: string | undefined;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  /** Cómo se dice un valor de la URL que ya no está entre las opciones. */
  readonly missing?: string;
  readonly onChange: (value: string | undefined) => void;
}

const optionsOf = (f: FacetSpec) =>
  f.value === undefined || f.options.some((o) => o.value === f.value)
    ? f.options
    : [...f.options, { value: f.value, label: f.missing ?? f.value }];

/**
 * La zona de filtros, igual en todas las pantallas que filtran (DESIGN.md › Filtros): primero el
 * periodo o el alcance, después los filtros y, si hay alguno puesto, «Limpiar». Con poco ancho, los
 * filtros van a un panel tras un botón que dice cuántos hay.
 */
export function FilterBar(props: {
  children?: ReactNode;
  facets?: readonly FacetSpec[];
  /** Quita todos los filtros a la vez (una sola navegación). */
  onClear?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const facets = props.facets ?? [];
  const on = facets.filter((f) => f.value !== undefined).length;
  return (
    <search className="flex flex-wrap items-center gap-2" aria-label="Filtros">
      <div className="flex min-w-0 flex-wrap gap-2 @max-xl:flex-1 @max-xl:[&>*]:grow">
        {props.children}
      </div>
      {facets.length > 0 ? (
        <>
          <div className="hidden flex-wrap items-center gap-2 @xl:flex">
            {facets.map((f) => (
              <Facet key={f.label} facet={f} />
            ))}
            {on > 0 && props.onClear ? (
              <Button variant="ghost" className="px-3 text-graphite" onClick={props.onClear}>
                Limpiar
              </Button>
            ) : null}
          </div>
          <Button className="px-3 @xl:hidden" onClick={() => setOpen(true)}>
            <ListFilter aria-hidden />
            Filtros
            {on > 0 ? <span className="tabular-nums">({on})</span> : null}
          </Button>
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetContent side="bottom" title="Filtros">
              <div className="flex flex-col gap-4 px-4 pt-1 pb-5">
                {facets.map((f) => (
                  <FacetField key={f.label} facet={f} />
                ))}
                <div className="flex gap-2">
                  {on > 0 && props.onClear ? (
                    <Button className="flex-1" onClick={props.onClear}>
                      Limpiar
                    </Button>
                  ) : null}
                  <SheetClose asChild>
                    <Button variant="primary" className="flex-1">
                      Hecho
                    </Button>
                  </SheetClose>
                </div>
              </div>
            </SheetContent>
          </Sheet>
        </>
      ) : null}
    </search>
  );
}

function FacetField(props: { facet: FacetSpec }) {
  const { facet: f } = props;
  const id = useId();
  return (
    <Field label={f.label} htmlFor={id}>
      <NativeSelect
        id={id}
        value={f.value ?? "*"}
        onChange={(e) => f.onChange(e.target.value === "*" ? undefined : e.target.value)}
        options={[{ value: "*", label: f.all }, ...optionsOf(f)]}
      />
    </Field>
  );
}

/** Con más opciones que esto, la lista lleva búsqueda. */
const SEARCH_FROM = 8;

function Facet(props: { facet: FacetSpec }) {
  const { facet: f } = props;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const options = optionsOf(f);
  const picked = options.find((o) => o.value === f.value);
  const needle = query.trim().toLocaleLowerCase("es");
  const shown: Option[] = [
    ...(needle ? [] : [{ key: "*", title: f.all }]),
    ...options
      .filter((o) => o.label.toLocaleLowerCase("es").includes(needle))
      .map((o) => ({ key: o.value, title: o.label })),
  ];
  return (
    <div
      className={cn(
        "flex h-9 max-w-72 items-center rounded-md bg-sheet pointer-coarse:h-11",
        picked
          ? "shadow-[inset_0_0_0_1.5px_var(--ink)]"
          : "shadow-[inset_0_0_0_1px_var(--rule)] hover:shadow-[inset_0_0_0_1px_var(--graphite)]",
      )}
    >
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          setQuery("");
        }}
      >
        <PopoverTrigger
          aria-label={`${f.label}: ${picked?.label ?? f.all}`}
          className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-3"
        >
          {picked ? (
            <span className="truncate font-strong">{picked.label}</span>
          ) : (
            <span>{f.label}</span>
          )}
          {picked ? null : <ChevronDown aria-hidden className="size-4 text-graphite" />}
        </PopoverTrigger>
        <PopoverContent>
          <OptionList
            label={f.label}
            selected={f.value ?? "*"}
            sections={[{ options: shown }]}
            status={shown.length === 0 ? "Nada coincide." : undefined}
            {...(options.length >= SEARCH_FROM
              ? {
                  search: {
                    placeholder: `Buscar ${f.label.toLowerCase()}`,
                    value: query,
                    set: setQuery,
                  },
                }
              : {})}
            onPick={(o) => {
              setOpen(false);
              f.onChange(o.key === "*" ? undefined : o.key);
            }}
          />
        </PopoverContent>
      </Popover>
      {picked ? (
        <button
          type="button"
          aria-label={`Quitar el filtro ${f.label.toLowerCase()}`}
          onClick={() => f.onChange(undefined)}
          className="mr-1 flex size-7 flex-none cursor-pointer items-center justify-center rounded-sm text-graphite hover:bg-hover-veil hover:text-ink pointer-coarse:size-10"
        >
          <X aria-hidden className="size-4" />
        </button>
      ) : null}
    </div>
  );
}
