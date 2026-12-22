import { ArrowDownWideNarrow, ChevronDown, ListFilter, X } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  CommandStatus,
  matches,
} from "./ui/command.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx";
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
  /** En qué orden sale la lista. */
  sort?: ReactNode;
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
      {props.sort ? <div className="@xl:ml-auto">{props.sort}</div> : null}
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

/** Con más opciones que esto, se elige escribiendo. */
const SEARCH_FROM = 8;
const ALL = "*";

/**
 * Un filtro: con pocas opciones, un menú; con muchas, una lista donde escribir. Elegido, dice su
 * valor y se quita con la ✕.
 */
function Facet(props: { facet: FacetSpec }) {
  const { facet: f } = props;
  const options = optionsOf(f);
  const picked = options.find((o) => o.value === f.value);
  const pick = (value: string) => f.onChange(value === ALL ? undefined : value);
  const many = options.length >= SEARCH_FROM;
  const trigger = (
    <button
      type="button"
      aria-label={`${f.label}: ${picked?.label ?? f.all}`}
      className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-3"
    >
      {picked ? (
        <span className="truncate font-strong">{picked.label}</span>
      ) : (
        <span>{f.label}</span>
      )}
      {picked ? null : <ChevronDown aria-hidden className="size-4 text-graphite" />}
    </button>
  );
  return (
    <div
      className={cn(
        "flex h-9 max-w-72 items-center rounded-md bg-sheet pointer-coarse:h-11",
        picked
          ? "shadow-[inset_0_0_0_1.5px_var(--ink)]"
          : "shadow-[inset_0_0_0_1px_var(--rule)] hover:shadow-[inset_0_0_0_1px_var(--graphite)]",
      )}
    >
      {many ? (
        <FacetSearch facet={f} options={options} onPick={pick}>
          {trigger}
        </FacetSearch>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-w-80">
            <DropdownMenuRadioGroup value={f.value ?? ALL} onValueChange={pick}>
              <DropdownMenuRadioItem value={ALL}>{f.all}</DropdownMenuRadioItem>
              {options.map((o) => (
                <DropdownMenuRadioItem key={o.value} value={o.value}>
                  {o.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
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

function FacetSearch(props: {
  facet: FacetSpec;
  options: readonly { readonly value: string; readonly label: string }[];
  onPick: (value: string) => void;
  children: ReactNode;
}) {
  const { facet: f } = props;
  const [open, setOpen] = useState(false);
  const item = (value: string, label: string) => (
    <CommandItem
      key={value}
      value={value}
      keywords={[label]}
      checked={(f.value ?? ALL) === value}
      onSelect={() => {
        setOpen(false);
        props.onPick(value);
      }}
    >
      <span className="line-clamp-2">{label}</span>
    </CommandItem>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{props.children}</PopoverTrigger>
      <PopoverContent>
        <Command label={f.label} filter={matches}>
          <CommandInput autoFocus placeholder={`Buscar ${f.label.toLowerCase()}`} />
          <CommandList label={f.label}>
            <CommandEmpty>
              <CommandStatus>Nada coincide.</CommandStatus>
            </CommandEmpty>
            {item(ALL, f.all)}
            {props.options.map((o) => item(o.value, o.label))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** El orden de una lista, al final de la barra de filtros. */
export function SortMenu<T extends string>(props: {
  value: T;
  options: readonly { readonly id: T; readonly label: string }[];
  onChange: (id: T) => void;
}) {
  const now = props.options.find((o) => o.id === props.value)?.label ?? "";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button className="px-3" aria-label={`Ordenar: ${now}`}>
          <ArrowDownWideNarrow aria-hidden />
          <span className="font-normal @max-xl:hidden">{now}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={props.value} onValueChange={(id) => props.onChange(id as T)}>
          {props.options.map((o) => (
            <DropdownMenuRadioItem key={o.id} value={o.id}>
              {o.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
