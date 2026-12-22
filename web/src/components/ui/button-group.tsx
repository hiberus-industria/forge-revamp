import type { ReactNode } from "react";

/** Botones que hacen lo mismo en varias direcciones, unidos: anterior, hoy y siguiente. */
export const ButtonGroup = (props: { label: string; children: ReactNode }) => (
  <fieldset
    aria-label={props.label}
    data-slot="button-group"
    className="m-0 flex min-w-0 border-0 p-0 [&>button]:rounded-none [&>button]:not-first:-ml-px [&>button]:first:rounded-l-md [&>button]:last:rounded-r-md [&>button:hover]:z-10"
  >
    {props.children}
  </fieldset>
);
