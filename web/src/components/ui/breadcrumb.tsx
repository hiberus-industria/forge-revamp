import type { ReactNode } from "react";

/** De dónde cuelga la pantalla: el enlace a su lista y, después, qué es esto. */
export function Breadcrumb(props: { parent: ReactNode; children: ReactNode }) {
  return (
    <nav aria-label="Ruta" data-slot="breadcrumb">
      <ol className="flex flex-wrap items-baseline gap-x-1.5">
        <li>{props.parent}</li>
        <li aria-hidden>/</li>
        <li className="min-w-0">{props.children}</li>
      </ol>
    </nav>
  );
}
