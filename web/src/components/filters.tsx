import type { ReactNode } from "react";
import { cn } from "../lib/utils.ts";

/** Barra de filtros (DESIGN.md › Layout): sobre el papel, entre la cabecera y la primera hoja. */
export function Toolbar(props: { children: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-center gap-3 @max-[760px]:[&>select]:flex-1">
      {props.children}
    </div>
  );
}

/** Chip de periodo o de alcance; el activo, con el subrayador. */
export function Chip(props: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={props.on}
      onClick={props.onClick}
      className={cn(
        "h-10 cursor-pointer rounded-md px-4",
        props.on
          ? "font-strong bg-highlighter text-ink"
          : "shadow-[inset_0_0_0_1px_var(--rule)] hover:bg-[var(--hover-veil)]",
      )}
    >
      {props.children}
    </button>
  );
}

/** Filtro de una lista corta; `label` es su nombre accesible, no se ve. */
export function Select(props: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <select
      aria-label={props.label}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
      className={cn(
        "h-10 min-w-0 rounded-md bg-transparent px-3 shadow-[inset_0_0_0_1px_var(--rule)]",
        props.className,
      )}
    >
      {props.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
