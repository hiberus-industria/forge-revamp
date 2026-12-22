import { type ReactNode, useEffect, useRef } from "react";
import { useWide } from "../hooks/use-wide.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { Sheet, SheetContent } from "./ui/sheet.tsx";

/*
 * Las plantillas de todas las pantallas (DESIGN.md › Layout). La página es una columna con 24 px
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

/** Un título largo (el de una issue lo escribe cualquiera) baja un escalón de la escala. */
const LONG_TITLE = 64;

/** Cabecera: de qué periodo o de dónde, la conclusión y, a la derecha, lo que se puede hacer. */
export function PageHeader(props: {
  context: ReactNode;
  title: string;
  /** Una frase, solo si dice algo que no está debajo. */
  lead?: string | undefined;
  actions?: ReactNode;
}) {
  const title = heading(props.title);
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
      <div className="min-w-0 flex-[1_1_340px]">
        <div className="type-caption mb-1 text-graphite">{props.context}</div>
        <h1
          className={cn(
            "max-w-[780px] text-balance break-words",
            title.length > LONG_TITLE
              ? "type-figure"
              : "type-display @max-xl:text-[22px] @max-xl:leading-[28px]",
          )}
        >
          {unbroken(title)}
        </h1>
        {props.lead ? (
          <p className="mt-1.5 max-w-[680px] text-pretty text-graphite">{props.lead}</p>
        ) : null}
      </div>
      {props.actions ? (
        <div className="flex flex-wrap items-center gap-2 @max-xl:w-full @max-xl:[&>button]:flex-1">
          {props.actions}
        </div>
      ) : null}
    </header>
  );
}

/** Lo que separa del borde de la ventana algo que se queda fijo al desplazar la página. */
const STICK = 32;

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
      const top = Math.min(STICK, window.innerHeight - el.offsetHeight - STICK);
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
      className="contents min-w-0 flex-col gap-6 @4xl:sticky @4xl:top-(--stick) @4xl:flex print:static"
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
    <div className="grid items-start gap-6 @4xl:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex min-w-0 flex-col gap-6">{props.children}</div>
      <StickyAside>{props.aside}</StickyAside>
    </div>
  );
}

/** El detalle de lo que se ha elegido en una lista. */
export interface Detail {
  /** Lo que cambia al elegir otra fila: el panel vuelve arriba. */
  readonly key: string;
  readonly context?: ReactNode;
  readonly title: ReactNode;
  readonly body: ReactNode;
}

/** Ancho de página desde el que el detalle cabe al lado de la lista (`@4xl`). */
const SIDE_BY_SIDE = 896;

/**
 * Una lista y, a su derecha, el detalle de la fila elegida (DESIGN.md › Lista y detalle): acompaña al
 * desplazarse y tiene su propio desplazamiento si no cabe. Con poco ancho, el detalle es un panel que
 * se abre al elegir (`open`) y se cierra.
 */
export function ListDetail(props: {
  detail: Detail | null;
  /** Se ha elegido una fila a propósito: con poco ancho, abre el panel. */
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const wide = useWide(box, SIDE_BY_SIDE);
  const { detail } = props;
  const context = detail?.context ? (
    <div className="type-caption mb-0.5 text-graphite">{detail.context}</div>
  ) : null;
  return (
    <div
      ref={box}
      className="grid items-start gap-6 @4xl:grid-cols-[minmax(0,1fr)_minmax(320px,30%)]"
    >
      <div className="flex min-w-0 flex-col gap-6">{props.children}</div>
      {detail && wide ? (
        <aside
          key={detail.key}
          data-sheet
          aria-label="Detalle"
          className="sticky top-8 max-h-[calc(100svh-64px)] overflow-y-auto rounded-lg bg-sheet p-5"
        >
          {context}
          <h2 className="type-title text-pretty break-words">{detail.title}</h2>
          <div className="mt-3">{detail.body}</div>
        </aside>
      ) : null}
      {detail && !wide ? (
        <Sheet open={props.open} onOpenChange={(open) => !open && props.onClose()}>
          <SheetContent side="right" title={detail.title} className="bg-sheet">
            <div className="px-4 pb-6">
              {context}
              {detail.body}
            </div>
          </SheetContent>
        </Sheet>
      ) : null}
    </div>
  );
}

/** Una parte del detalle: su nombre sobre una regla en tinta y sus filas. */
export function DetailBlock(props: { title: string; children: ReactNode }) {
  return (
    <section className="mt-5 first:mt-0">
      <h3 className="border-b border-ink pb-1 font-strong">{props.title}</h3>
      <ul>{props.children}</ul>
    </section>
  );
}

/** Una fila del detalle: qué, en qué consiste y su cifra o su estado. */
export function DetailRow(props: {
  label: ReactNode;
  sub?: ReactNode;
  red?: boolean;
  value?: ReactNode;
}) {
  return (
    <li className="flex items-baseline justify-between gap-4 border-b border-rule py-2 last:border-b-0">
      <span className="min-w-0">
        <span className="line-clamp-2 break-words">{props.label}</span>
        {props.sub ? (
          <span
            className={cn("type-caption block", props.red ? "text-red-pencil" : "text-graphite")}
          >
            {props.sub}
          </span>
        ) : null}
      </span>
      {props.value === undefined ? null : <span className="num flex-none">{props.value}</span>}
    </li>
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
  <div className="order-first min-w-0 @4xl:order-none">{props.children}</div>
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
    <section id={props.id} data-sheet className="min-w-0 rounded-lg bg-sheet">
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
      <div className={props.flush ? "pb-2" : cn(INSET, "pb-5")}>{props.children}</div>
    </section>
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
