import type { CSSProperties, ReactNode } from "react";
import { cn } from "../lib/utils.ts";
import { INSET } from "./page.tsx";

/**
 * Lista a sangre con columnas comunes (DESIGN.md › Layout): una rejilla y cada fila una subrejilla,
 * así las columnas miden lo que su contenido y casan entre filas y grupos. Es la única forma de
 * hacer filas que no son una tabla de cifras. `mobile`: columnas con poco ancho (por defecto, una).
 */
export function List(props: {
  label: string;
  columns: string;
  /** Entre 576 y 896 px, si alguna columna no cabe. */
  medium?: string;
  mobile?: string;
  /** Con un detalle al lado (`ListDetail`), las columnas de página ancha piden más página: 1100 px. */
  beside?: boolean;
  children: ReactNode;
}) {
  const style = {
    "--cols": props.columns,
    "--cols-md": props.medium ?? props.columns,
    "--cols-sm": props.mobile ?? "minmax(0, 1fr)",
  } as CSSProperties;
  return (
    <ul
      aria-label={props.label}
      style={style}
      className={cn(
        "grid grid-cols-(--cols-sm) gap-x-4 @xl:grid-cols-(--cols-md) @xl:gap-x-6",
        props.beside ? "@beside:grid-cols-(--cols)" : "@4xl:grid-cols-(--cols)",
      )}
    >
      {props.children}
    </ul>
  );
}

const SUB = cn("col-span-full grid grid-cols-subgrid", INSET);

/** Una fila. `interactive` si toda ella se pulsa; `selected`, abierta o recién cambiada. */
export function ListRow(props: {
  children: ReactNode;
  interactive?: boolean;
  selected?: boolean;
  className?: string;
}) {
  return (
    <li
      className={cn(
        SUB,
        "items-baseline gap-y-0.5 border-b border-rule py-2.5 last:border-b-0",
        props.interactive && "group relative hover:bg-hover-veil",
        props.selected && "bg-highlighter-soft hover:bg-highlighter-soft",
        props.className,
      )}
    >
      {props.children}
    </li>
  );
}

/** Nombres de las columnas; con poco ancho no hacen falta. */
export function ListHead(props: { children: ReactNode; keep?: boolean }) {
  return (
    <li
      aria-hidden
      className={cn(
        SUB,
        "type-caption items-end border-b border-rule pb-2 text-graphite",
        !props.keep && "@max-xl:hidden",
      )}
    >
      {props.children}
    </li>
  );
}

/** Cabecera de grupo: nombre y su total; regla en tinta. */
export function ListGroup(props: { children: ReactNode }) {
  return (
    <li
      className={cn(
        SUB,
        "items-baseline border-b border-ink pt-5 pb-1.5 font-strong first:pt-1 has-[button]:pb-2.5",
      )}
    >
      {props.children}
    </li>
  );
}
