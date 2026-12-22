import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cn } from "../lib/utils.ts";
import type { IsoDay } from "../locale.ts";
import {
  type Axis,
  type Bar,
  baseline,
  type Mark,
  marks as marksOf,
  normalBand,
  type TraceItem,
} from "./issue-trace.ts";

/** Rejilla de tres columnas del trazo (DESIGN.md › Layout): etiqueta | trazo | nota al margen. */
export const TL =
  "grid grid-cols-[minmax(220px,280px)_minmax(0,1fr)_minmax(140px,220px)] @max-[760px]:grid-cols-1";

const LANE = 56;
const BASE = 14;
const MAX_BAR = 38;

/** La leyenda va en la cabecera de la hoja, antes del dibujo. */
export function TraceLegend(props: { band?: boolean }) {
  return (
    <span className="flex flex-wrap gap-x-4">
      <span className="flex items-center gap-1.5">
        <span aria-hidden className="inline-block h-3 w-1.5 rounded-[1px] bg-ink" />
        sesión, alta si costó más
      </span>
      <span className="flex items-center gap-1.5">
        <span aria-hidden className="inline-block h-3 w-1.5 rounded-[1px] bg-red-pencil" />
        contexto por encima del 70&nbsp;%
      </span>
      <span className="flex items-center gap-1.5">
        <span aria-hidden className="inline-block size-2.5 rounded-full bg-ink" />
        merge
      </span>
      {props.band === false ? null : (
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-3 w-4 rounded-[2px] bg-graphite/25" />
          lo normal de su tipo
        </span>
      )}
    </span>
  );
}

/** La lista con el eje común arriba (cada lunes y hoy). */
export function TraceList(props: { label: string; axis: Axis; children: ReactNode }) {
  const n = props.axis.days.length;
  return (
    <ul aria-label={props.label} className="flex flex-col">
      <li aria-hidden className={cn(TL, "@max-[760px]:hidden")}>
        <span />
        <span className="relative h-5">
          {props.axis.labels.map((l) => (
            <span
              key={l.index}
              className={cn(
                "type-caption absolute top-0 whitespace-nowrap",
                l.today ? "highlight-label text-ink" : "text-graphite",
              )}
              style={{ left: `${(l.index / n) * 100}%` }}
            >
              {l.text}
            </span>
          ))}
        </span>
        <span />
      </li>
      {props.children}
    </ul>
  );
}

/** Cabecera de grupo: una sola celda, nombre y subtotal en grafito, regla en tinta. */
export function TraceGroup(props: { label: string; sum: string; children: ReactNode }) {
  return (
    <>
      <li className="border-b border-ink pt-4 pb-2">
        <span className="font-strong">{props.label}</span>{" "}
        <span className="type-caption text-graphite">{props.sum}</span>
      </li>
      {props.children}
    </>
  );
}

export interface TraceRowProps {
  readonly item: TraceItem;
  readonly title: string;
  readonly meta: string;
  /** El coste como se ve («31,40 €»). */
  readonly cost: string;
  /** «3,2 veces lo normal» en rojo (R5), si lo es. */
  readonly times: string | null;
  /** Línea secundaria bajo el coste («de 40,10 € en total»). */
  readonly costNote?: string | null;
  readonly note: string | null;
  readonly bars: readonly Bar[];
  readonly axis: Axis;
  /** Días pendientes de confirmar (en rojo en el eje de Tu trabajo). */
  readonly pending?: ReadonlySet<IsoDay>;
}

/** Una issue con su trazo (visual-direction § El trazo de la issue); abre su ficha. */
export function TraceRow(props: TraceRowProps) {
  const { item, axis } = props;
  return (
    <li className={cn(TL, "border-b border-rule last:border-b-0")}>
      <span className="flex min-w-0 flex-col py-3 pr-4">
        <Link
          to="/work-items/$id"
          params={{ id: item.id }}
          className="truncate no-underline hover:underline"
        >
          {props.title}
        </Link>
        <span className="type-caption mono truncate text-graphite">{props.meta}</span>
        <span className="flex flex-wrap items-baseline gap-x-1">
          <span className={cn("num text-left", item.delivered ? "ink font-strong" : "pencil")}>
            {props.cost}
          </span>
          {props.times ? (
            <span className="type-caption text-red-pencil">, {props.times}</span>
          ) : null}
        </span>
        {props.costNote ? (
          <span className="type-caption text-graphite">{props.costNote}</span>
        ) : null}
      </span>
      <TraceLane
        axis={axis}
        bars={props.bars}
        marks={marksOf(item.unit?.milestones ?? null, axis.days)}
        delivered={item.delivered}
        band={normalBand(props.bars, item.unit, axis.days.length)}
        pending={props.pending}
      />
      <span className="pencil type-caption py-3 pl-4 @max-[760px]:pt-0 @max-[760px]:pl-0">
        {props.note}
      </span>
    </li>
  );
}

/** El dibujo del trazo: sesiones, línea base, hitos y banda sobre un eje (de fechas o relativo). */
export function TraceLane(props: {
  axis: Axis;
  bars: readonly Bar[];
  marks: readonly Mark[];
  delivered: boolean;
  band?: { from: number; to: number } | null;
  pending?: ReadonlySet<IsoDay> | undefined;
}) {
  const { axis, band, delivered, marks } = props;
  const n = axis.days.length;
  const x = (i: number) => `${(i / n) * 100}%`;
  const mid = (i: number) => `${((i + 0.5) / n) * 100}%`;
  const base = baseline(props.bars, n, delivered);
  return (
    <span className="py-3">
      <span className="relative block" style={{ height: LANE }} aria-hidden>
        {axis.weekends.map((i) => (
          <span
            key={`w${i}`}
            className="absolute top-0 bottom-0 bg-rule opacity-20"
            style={{ left: x(i), width: `${100 / n}%` }}
          />
        ))}
        {axis.days.flatMap((d, i) =>
          props.pending?.has(d)
            ? [
                <span
                  key={`p${d}`}
                  className="absolute top-0 bottom-0 bg-red-pencil opacity-10"
                  style={{ left: x(i), width: `${100 / n}%` }}
                />,
              ]
            : [],
        )}
        {band ? (
          <span
            className="absolute h-3.5 rounded-[2px] bg-graphite/20"
            style={{
              bottom: BASE - 6,
              left: x(band.from),
              width: `${((band.to + 1 - band.from) / n) * 100}%`,
            }}
          />
        ) : null}
        {base ? (
          <span
            className={cn(
              "absolute h-0.5",
              delivered
                ? "bg-ink"
                : "bg-[repeating-linear-gradient(90deg,var(--graphite)_0_4px,transparent_4px_7px)]",
            )}
            style={{
              bottom: BASE,
              left: x(base.from),
              width: `${((base.to + 1 - base.from) / n) * 100}%`,
            }}
          />
        ) : null}
        {props.bars.map((b) => (
          <span
            key={`${b.index}-${b.stack}`}
            className={cn(
              "absolute w-1.5 rounded-[1px]",
              b.highContext ? "bg-red-pencil" : delivered ? "bg-ink" : "bg-graphite",
            )}
            style={{
              bottom: BASE + 1,
              left: `calc(${mid(b.index)} + ${b.stack * 8 - 3}px)`,
              height: Math.max(5, Math.round(b.height * MAX_BAR)),
            }}
          />
        ))}
        {marks.map((m) => (
          <MarkGlyph key={`${m.kind}${m.index}`} mark={m} left={mid(m.index)} />
        ))}
      </span>
      <span className="sr-only">
        {props.bars.length === 1 ? "1 sesión" : `${props.bars.length} sesiones`}:{" "}
        {props.bars.map((b) => b.label).join("; ")}
        {marks.length > 0 ? `. ${marks.map((m) => m.label).join(", ")}.` : ""}
      </span>
    </span>
  );
}

/** Hitos bajo la línea base: rayas (PR lista en tinta, revisión en grafito) y merge (punto). */
function MarkGlyph(props: { mark: Mark; left: string }) {
  const { kind } = props.mark;
  if (kind === "merge") {
    return (
      <span
        className="absolute size-2.5 rounded-full bg-ink"
        style={{ bottom: BASE - 4, left: `calc(${props.left} + 6px)` }}
      />
    );
  }
  if (kind === "ci") {
    return (
      <span
        className="absolute size-1.5 bg-red-pencil"
        style={{ bottom: BASE - 11, left: `calc(${props.left} - 10px)` }}
      />
    );
  }
  return (
    <span
      className={cn("absolute h-2 w-0.5", kind === "ready" ? "bg-ink" : "bg-graphite")}
      style={{ bottom: BASE - 10, left: `calc(${props.left} - 1px)` }}
    />
  );
}
