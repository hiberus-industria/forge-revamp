import { type ReactNode, useEffect, useRef } from "react";
import { InSlot } from "../layout/slots.tsx";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";

/*
 * Las plantillas de todas las pantallas (DESIGN.md › Layout). La página es una columna con 20 px
 * entre bloques: ningún bloque lleva margen propio. Los cortes (`@xl`, `@4xl`) miden la página, no
 * la ventana: con el menú plegado cabe más.
 */

/** Un título no lleva punto final, aunque la plantilla sea una frase («…, S. A. U.» lo conserva). */
const heading = (text: string): string =>
  /\b[A-Z]\.$/.test(text) ? text : text.replace(/\.$/, "");

/** Una matrícula o un código corto («HIB-LT-04512») no se parte por sus guiones. */
const unbroken = (text: string): ReactNode =>
  text.split(/(\S+-\S*\d\S*)/).map((part, i) =>
    i % 2 === 1 && part.length <= 18 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: trozos fijos de un mismo texto.
      <span key={i} className="whitespace-nowrap">
        {part}
      </span>
    ) : (
      part
    ),
  );

/**
 * Cabecera, igual en todas las pantallas. La barra dice dónde se está: el nombre de la pantalla (lo
 * pone el marco), de qué detalle y de qué periodo. En la página, el titular, una línea debajo y, a la
 * derecha, lo que se puede hacer con lo que nombra. La línea ocupa su sitio aunque no haya nada que
 * decir y los botones no suman alto: lo que sigue empieza siempre a la misma altura.
 */
export function PageHeader(props: {
  /** De qué periodo, junto al nombre de la pantalla. */
  context?: string | null;
  /** El nombre corto de un detalle («osiris-platform #1150»), tras el de su lista. */
  crumb?: string;
  /** Nulo mientras llega. */
  title: string | null;
  lead?: string | null | undefined;
  actions?: ReactNode;
}) {
  const title = props.title === null ? null : heading(props.title);
  return (
    <>
      <InSlot name="bar">
        {props.crumb ? (
          <span className="truncate font-strong max-md:hidden" title={props.crumb}>
            {props.crumb}
          </span>
        ) : null}
        {props.context ? (
          <span
            className="type-caption truncate pt-0.5 text-graphite max-lg:hidden"
            title={props.context}
          >
            {props.context}
          </span>
        ) : null}
      </InSlot>
      {/* Con poco ancho, el titular rodea los botones y sigue por debajo a toda la línea. */}
      <header className="gap-x-4 @xl:grid @xl:grid-cols-[minmax(0,1fr)_auto]">
        {props.actions ? (
          <div className="flex items-center gap-2 @max-xl:float-right @max-xl:-mt-3.5 @max-xl:-mb-0.5 @max-xl:ml-3 @xl:col-start-2 @xl:row-span-2 @xl:row-start-1 @xl:self-center">
            {props.actions}
          </div>
        ) : null}
        <h1
          className={cn(
            "type-headline text-pretty break-words @xl:col-start-1",
            // El nombre de un detalle se lee entero: no sale en ningún otro sitio.
            props.crumb ? "@4xl:line-clamp-2" : "@4xl:line-clamp-1",
          )}
          title={title ?? undefined}
        >
          {title === null ? (
            <>
              <span className="sr-only">Cargando…</span>
              <span aria-hidden className="my-1 block h-5 w-96 max-w-4/5 rounded-sm bg-track" />
            </>
          ) : (
            unbroken(title)
          )}
        </h1>
        <p
          className="mt-0.5 min-h-[22px] text-pretty text-graphite @xl:col-start-1 @4xl:line-clamp-1"
          title={props.lead ?? undefined}
        >
          {props.lead}
        </p>
      </header>
    </>
  );
}

/** Lo que separa del borde de la ventana algo que se queda fijo al desplazar la página. */
const STICK = 24;
/** La barra de arriba, que tampoco se mueve. */
const BAR = 56;

/**
 * La columna de al lado acompaña al desplazarse. Si es más alta que la ventana, primero se deja leer
 * hasta el final y entonces se queda: sin barra de desplazamiento propia.
 */
function StickyAside(props: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const place = () => {
      const top = Math.min(BAR + STICK, window.innerHeight - el.offsetHeight - STICK);
      el.style.setProperty("--stick", `${top}px`);
    };
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, []);
  return (
    <div
      ref={box}
      className="contents min-w-0 flex-col gap-5 @4xl:sticky @4xl:top-(--stick) @4xl:flex print:static"
    >
      {props.children}
    </div>
  );
}

/**
 * Dos columnas: lo principal y, a la derecha, lo que lo acompaña. Con poco ancho va debajo, salvo lo
 * que pide una acción (`First`), que sube.
 */
export function Columns(props: { aside: ReactNode; children: ReactNode }) {
  return (
    <div className="grid items-start gap-5 @4xl:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex min-w-0 flex-col gap-5">{props.children}</div>
      <StickyAside>{props.aside}</StickyAside>
    </div>
  );
}

/**
 * Lo que hay que saber y el botón que lo resuelve: apilados en la columna de al lado y en móvil; en
 * una columna ancha, en la misma línea.
 */
export const CallToAction = (props: { children: ReactNode; action: ReactNode }) => (
  <div className="flex flex-col gap-4 @xl:@max-4xl:flex-row @xl:@max-4xl:items-end @xl:@max-4xl:justify-between">
    <div className="min-w-0">{props.children}</div>
    <div className="flex flex-none gap-2 [&>:first-child]:flex-1">{props.action}</div>
  </div>
);

/** Dentro de `aside`: con una sola columna, lo primero de la página. */
export const First = (props: { children: ReactNode }) => (
  <div className="order-first min-w-0 empty:hidden @4xl:order-none">{props.children}</div>
);

/** El margen lateral de una hoja; las filas a sangre lo llevan dentro. */
export const INSET = "px-4 @xl:px-6";

/**
 * Hoja: su título, una nota o un control en la misma línea y el contenido. `flush` si dentro hay
 * filas o una tabla, que van de borde a borde.
 */
export function Section(props: {
  title: string;
  /** Antes del título: marcar todo lo que hay debajo. */
  lead?: ReactNode;
  aside?: ReactNode;
  flush?: boolean;
  id?: string;
  children: ReactNode;
}) {
  return (
    <section id={props.id} data-sheet className="min-w-0 overflow-clip rounded-lg bg-sheet">
      <div
        className={cn(
          INSET,
          "flex min-h-14 flex-wrap items-center justify-between gap-x-6 gap-y-1 pt-3.5 pb-2.5",
        )}
      >
        <div className="flex min-w-0 items-center gap-4 @xl:gap-6">
          {props.lead}
          <h2 className="type-title text-balance">{heading(props.title)}</h2>
        </div>
        {props.aside ? (
          <div className="type-caption flex flex-wrap items-center gap-x-4 gap-y-1 text-graphite @max-xl:has-[form,[data-actions]]:w-full">
            {props.aside}
          </div>
        ) : null}
      </div>
      <div className={props.flush ? undefined : cn(INSET, "pb-5")}>{props.children}</div>
    </section>
  );
}

/** Datos con su cifra, uno por línea: igual en todas las hojas de al lado. */
export function Figures(props: {
  label?: string;
  rows: readonly {
    readonly key: string;
    readonly name: ReactNode;
    readonly under?: string | undefined;
    readonly value: ReactNode;
  }[];
}) {
  return (
    <ul aria-label={props.label} className="mt-3">
      {props.rows.map((r) => (
        <li
          key={r.key}
          className="flex items-baseline justify-between gap-4 border-t border-rule py-2 last:pb-0"
        >
          <span className="min-w-0">
            <span className="block truncate">{r.name}</span>
            {r.under ? <span className="type-caption block text-graphite">{r.under}</span> : null}
          </span>
          <span className="num flex-none">{r.value}</span>
        </li>
      ))}
    </ul>
  );
}

/** Qué pasó y el siguiente paso; el porqué, solo si no se sobreentiende. */
export function Empty(props: { message: string; why?: ReactNode; action?: ReactNode }) {
  return (
    <div className="max-w-[560px]">
      <p>{props.message}</p>
      {props.why ? <p className="type-caption mt-0.5 text-graphite">{props.why}</p> : null}
      {props.action ? <div className="mt-3 flex flex-wrap gap-2">{props.action}</div> : null}
    </div>
  );
}

/** Lo que acaba de pasar, en su sitio: hecho (subrayado) o fallido (rojo). */
export function Notice(props: { children: ReactNode; bad?: boolean }) {
  return (
    <p
      role={props.bad ? "alert" : "status"}
      className={cn(
        "rounded-md px-3 py-2",
        props.bad ? "bg-red-pencil/8 text-red-pencil" : "bg-highlighter-soft",
      )}
    >
      {props.children}
    </p>
  );
}

/** Mientras llega el dato: el hueco de unas filas, quieto. */
export function Loading() {
  return (
    <div className="flex flex-col gap-3 py-1" role="status">
      <span className="sr-only">Cargando…</span>
      {["w-3/4", "w-11/12", "w-2/3"].map((width) => (
        <span key={width} aria-hidden className={cn("h-4 rounded-sm bg-track", width)} />
      ))}
    </div>
  );
}

/** Una lectura que falló: qué no se pudo cargar y cómo reintentarlo. */
export function LoadFailed(props: { what: string; onRetry: () => void }) {
  return (
    <Empty
      message={`No se pudieron cargar ${props.what}.`}
      action={<Button onClick={props.onRetry}>Reintentar</Button>}
    />
  );
}

/** Estado en una palabra: un cuadro (rojo si pide algo, tinta si va bien, hueco si no dice nada). */
export function Status(props: { tone: "bad" | "good" | "quiet"; children: ReactNode }) {
  return (
    <span
      className={cn("inline-flex items-baseline gap-2", props.tone === "bad" && "text-red-pencil")}
    >
      <span
        aria-hidden
        className={cn(
          "size-2 flex-none rounded-[2px]",
          props.tone === "bad"
            ? "bg-red-pencil"
            : props.tone === "good"
              ? "bg-ink"
              : "shadow-[inset_0_0_0_1.5px_var(--graphite)]",
        )}
      />
      <span className="min-w-0">{props.children}</span>
    </span>
  );
}
