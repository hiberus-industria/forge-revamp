import { type ReactNode, useEffect, useRef } from "react";
import { Toaster } from "../components/ui/toast.tsx";
import { cn } from "../lib/utils.ts";
import { Brand } from "./app-shell.tsx";

export interface StepItem {
  readonly key: string;
  readonly label: string;
  readonly done: boolean;
  /** Aún no toca: falta el anterior. */
  readonly locked: boolean;
}

/**
 * El marco de un recorrido por pasos (Primeros pasos, D221): no es la app, así que no lleva su menú
 * ni su barra. Arriba, la marca y la salida; debajo, una columna centrada con los pasos y el actual.
 */
export function StepsShell(props: {
  label: string;
  steps: readonly StepItem[];
  /** Posición del paso actual, desde 0. */
  current: number;
  onGo: (index: number) => void;
  /** Dejarlo para luego; nulo cuando ya no queda nada que dejar. */
  exit: ReactNode;
  title: string;
  lead: string;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(props.current);
  // Al cambiar de paso se empieza por su titular: arriba, y ahí sigue el teclado y el lector.
  useEffect(() => {
    if (shown.current === props.current) return;
    shown.current = props.current;
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [props.current]);
  return (
    <div className="flex min-h-svh flex-col">
      <header
        data-slot="bar"
        className="flex h-14 flex-none items-center justify-between px-4 md:px-8"
      >
        <Brand />
        {/* Su texto, no su caja, acaba en el margen. */}
        <div className="-mr-4">{props.exit}</div>
      </header>
      <main className="mx-auto w-full max-w-[784px] flex-1 px-4 pt-5 pb-24 md:px-8 md:pt-12">
        <div className="@container flex flex-col gap-8">
          <Steps {...props} />
          <div className="flex flex-col gap-5">
            <header>
              <h1 ref={heading} tabIndex={-1} className="type-headline text-pretty outline-none">
                {props.title}
              </h1>
              <p className="mt-0.5 min-h-[22px] text-pretty text-graphite">{props.lead}</p>
            </header>
            {props.children}
          </div>
        </div>
      </main>
      <Toaster />
    </div>
  );
}

/** Los pasos en una línea: hechos con ✓, el actual subrayado y los que aún no tocan, bloqueados. */
function Steps(props: {
  label: string;
  steps: readonly StepItem[];
  current: number;
  onGo: (index: number) => void;
}) {
  return (
    <nav aria-label={props.label}>
      <ol className="flex items-center gap-2">
        {props.steps.map((s, i) => {
          const active = i === props.current;
          return (
            <li key={s.key} className="flex flex-none items-center gap-2 not-last:flex-auto">
              <button
                type="button"
                disabled={s.locked}
                aria-current={active ? "step" : undefined}
                onClick={() => props.onGo(i)}
                className={cn(
                  "flex h-9 min-w-9 flex-none cursor-pointer items-center justify-center gap-2 rounded-md px-2 whitespace-nowrap disabled:cursor-default disabled:text-graphite pointer-coarse:h-11 pointer-coarse:min-w-11",
                  active
                    ? "bg-highlighter font-strong text-accent-foreground"
                    : "enabled:hover:bg-hover-veil",
                )}
              >
                <span
                  className={cn(
                    "type-tick flex size-5 flex-none items-center justify-center rounded-sm font-strong",
                    s.done ? "bg-ink text-on-ink" : "shadow-[inset_0_0_0_1px_currentColor]",
                  )}
                >
                  {s.done ? "✓" : i + 1}
                  {s.done ? <span className="sr-only">Hecho:</span> : null}
                </span>
                {/* Con poco ancho no caben los nombres: el del actual ya lo dice el titular. */}
                <span className="@max-2xl:sr-only">{s.label}</span>
              </button>
              {i < props.steps.length - 1 ? (
                <span aria-hidden className="h-px min-w-2 flex-1 bg-rule" />
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
