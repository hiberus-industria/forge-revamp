import { Check, Search } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { cn } from "../lib/utils.ts";
import { Input } from "./ui/input.tsx";

export interface Option {
  readonly key: string;
  readonly title: string;
  readonly meta?: string;
  /** Por qué elegirla no basta, en rojo. */
  readonly warning?: string | null;
}

/**
 * Elegir de una lista, con búsqueda si es larga: los filtros y «Asignar» usan esta. Flechas para
 * moverse, Intro para elegir; Esc lo gestiona quien la abre.
 */
export function OptionList<O extends Option>(props: {
  label: string;
  sections: readonly { readonly label?: string; readonly options: readonly O[] }[];
  selected?: string | undefined;
  onPick: (option: O) => void;
  /** Con búsqueda: su texto y qué hacer al cambiarlo. */
  search?: {
    readonly placeholder: string;
    readonly value: string;
    readonly set: (v: string) => void;
  };
  /** En lugar de la lista: cargando, error o sin resultados. */
  status?: ReactNode;
}) {
  const id = useId();
  const flat = props.sections.flatMap((s) => s.options);
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      flat.findIndex((o) => o.key === props.selected),
    ),
  );
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (move !== undefined) {
      e.preventDefault();
      setActive((i) => Math.min(flat.length - 1, Math.max(0, i + move)));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const option = props.status ? undefined : flat[active];
      if (option) props.onPick(option);
    }
  };
  const current = flat[active] ? `${id}-${active}` : undefined;
  return (
    <div className="flex min-h-0 flex-col gap-1.5">
      {props.search ? (
        <div className="relative">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-graphite"
          />
          <Input
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls={id}
            aria-activedescendant={current}
            aria-label={props.search.placeholder}
            placeholder={props.search.placeholder}
            value={props.search.value}
            onChange={(e) => {
              props.search?.set(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            className="pl-8"
          />
        </div>
      ) : null}
      <div
        ref={box}
        id={id}
        role="listbox"
        aria-label={props.label}
        {...(props.search
          ? {}
          : { tabIndex: 0, onKeyDown, "aria-activedescendant": current, autoFocus: true })}
        className="max-h-80 overflow-y-auto outline-none"
      >
        {props.status ? (
          <p className="type-caption px-2 py-2 text-graphite">{props.status}</p>
        ) : (
          props.sections.map((s) => (
            <Fragment key={s.label ?? ""}>
              {s.label ? (
                <p aria-hidden className="type-caption px-2 pt-2 pb-1 text-graphite">
                  {s.label}
                </p>
              ) : null}
              {s.options.map((o) => {
                const index = flat.indexOf(o);
                return (
                  <div
                    key={o.key}
                    id={`${id}-${index}`}
                    data-index={index}
                    role="option"
                    aria-selected={
                      props.selected === undefined ? index === active : o.key === props.selected
                    }
                    tabIndex={-1}
                    onMouseEnter={() => setActive(index)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => props.onPick(o)}
                    onKeyDown={() => {}}
                    className={cn(
                      "flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 pointer-coarse:min-h-11",
                      index === active && "bg-hover-veil",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2">{o.title}</span>
                      {o.meta ? (
                        <span className="type-caption block text-graphite">{o.meta}</span>
                      ) : null}
                      {o.warning ? (
                        <span className="type-caption block text-red-pencil">{o.warning}</span>
                      ) : null}
                    </span>
                    {o.key === props.selected ? <Check aria-hidden className="size-4" /> : null}
                  </div>
                );
              })}
            </Fragment>
          ))
        )}
      </div>
    </div>
  );
}
