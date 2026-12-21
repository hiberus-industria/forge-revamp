import type { ReactNode } from "react";
import { Button } from "./ui/button.tsx";

/**
 * Anatomía común de todas las pantallas (DESIGN.md › Layout): cabecera sobre el papel (contexto,
 * título con la conclusión, entradilla y, en la columna del margen, la acción principal) y hojas.
 */
export function PageHeader(props: {
  /** Línea de contexto: fecha, periodo o miga (con enlaces). */
  context: ReactNode;
  title: string;
  lead?: string | undefined;
  /** La acción principal, si la hay: ocupa la columna de 268 px del margen. */
  action?: ReactNode;
}) {
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
      <div className="max-w-[760px] flex-[1_1_520px]">
        <p className="type-caption mb-2 text-graphite">{props.context}</p>
        <h1 className="type-display text-balance @max-[760px]:text-[28px] @max-[760px]:leading-9">
          {props.title}
        </h1>
        {props.lead ? (
          <p className="type-lead mt-3 text-balance @max-[760px]:text-base @max-[760px]:leading-6">
            {props.lead}
          </p>
        ) : null}
      </div>
      {props.action ? (
        <div className="flex flex-[0_0_268px] flex-col items-stretch gap-2 @max-[760px]:flex-[1_1_100%]">
          {props.action}
        </div>
      ) : null}
    </header>
  );
}

/** Hoja: superficie `sheet` con su `h2` y, en la misma línea, una nota o sus controles. */
export function Sheet(props: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-md bg-sheet px-7 py-6 @max-[760px]:px-4 @max-[760px]:py-5">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2">
        <h2 className="type-title">{props.title}</h2>
        {props.aside ? <div className="type-caption text-graphite">{props.aside}</div> : null}
      </div>
      {props.children}
    </section>
  );
}

/** Cero estados vacíos mudos: qué pasó (20 px), por qué (grafito) y el siguiente paso. */
export function EmptyState(props: { message: string; why?: ReactNode; action?: ReactNode }) {
  return (
    <div>
      <p className="type-title font-normal">{props.message}</p>
      {props.why ? <p className="mt-1 text-graphite">{props.why}</p> : null}
      {props.action ? (
        <div className="mt-4 flex flex-wrap items-center gap-3">{props.action}</div>
      ) : null}
    </div>
  );
}

/** Hojas separadas 24 px, nunca anidadas. */
export function Sheets(props: { children: ReactNode }) {
  return <div className="flex flex-col gap-6">{props.children}</div>;
}

/** Una lectura que falló: qué no se pudo cargar y cómo reintentarlo. */
export function LoadFailed(props: { what: string; onRetry: () => void }) {
  return (
    <EmptyState
      message={`No se pudieron cargar ${props.what}.`}
      why="Puede ser un corte momentáneo de la conexión con Forge."
      action={<Button onClick={props.onRetry}>Reintentar</Button>}
    />
  );
}
