import type * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Tabla de cifras, a sangre dentro de su hoja: la primera y la última celda llevan el margen de la
 * hoja, así la regla y el fondo de cada fila van de borde a borde. `wide` esconde una columna en
 * móvil.
 */
export function Table({ className, ...props }: React.ComponentProps<"table">) {
  return (
    <table
      data-slot="table"
      className={cn("w-full border-collapse text-left", className)}
      {...props}
    />
  );
}

/** En móvil, la última columna que se ve lleva el margen aunque detrás haya otras escondidas. */
const cell =
  "px-1.5 first:pl-4 last:pr-4 @max-xl:not-[:has(~:not([data-wide]))]:pr-4 @xl:px-2.5 @xl:first:pl-6 @xl:last:pr-6";
interface CellProps {
  /** Cifra: a la derecha y sin partirse. */
  readonly num?: boolean;
  /** Solo en pantallas anchas. */
  readonly wide?: boolean;
}
const kind = ({ num, wide }: CellProps) => cn(num && "num", wide && "hidden @xl:table-cell");

export function TableHead({
  className,
  num,
  wide,
  ...props
}: React.ComponentProps<"th"> & CellProps) {
  return (
    <th
      scope="col"
      data-wide={wide || undefined}
      className={cn(
        cell,
        "type-caption border-b border-rule pb-2 align-bottom font-normal text-graphite",
        kind({ ...(num ? { num } : {}), ...(wide ? { wide } : {}) }),
        className,
      )}
      {...props}
    />
  );
}

export function TableRow({
  className,
  selected,
  ...props
}: React.ComponentProps<"tr"> & { selected?: boolean }) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-b border-rule last:border-b-0 has-[a,button]:hover:bg-hover-veil",
        selected && "bg-highlighter-soft",
        className,
      )}
      {...props}
    />
  );
}

export function TableCell({
  className,
  num,
  wide,
  ...props
}: React.ComponentProps<"td"> & CellProps) {
  return (
    <td
      data-wide={wide || undefined}
      className={cn(
        cell,
        "py-2.5 align-baseline",
        kind({ ...(num ? { num } : {}), ...(wide ? { wide } : {}) }),
        className,
      )}
      {...props}
    />
  );
}

/** Cabecera de grupo: nombre y, a la derecha, su total; regla en tinta. */
export function TableGroup({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      scope="colgroup"
      className={cn(cell, "border-b border-ink pt-6 pb-1.5 font-strong", className)}
      {...props}
    />
  );
}
