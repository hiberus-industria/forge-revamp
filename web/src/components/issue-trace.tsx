import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cn } from "../lib/utils.ts";
import {
  type Axis,
  type Bar,
  baseline,
  type Mark,
  marks as marksOf,
  normalBand,
  type TraceItem,
} from "./issue-trace.ts";
import { List, ListGroup, ListHead, ListRow } from "./list.tsx";
import { Hint } from "./ui/tooltip.tsx";

/** Alto del trazo y de lo que va bajo su línea base, en px. */
const LANE = 44;
const BASE = 8;

/**
 * Leyenda: solo lo que sale en el dibujo y no se explica solo. Qué es cada barra, en la ayuda.
 */
export function TraceLegend(props: { high: boolean; normal: boolean }) {
  return (
    <>
      {props.high ? (
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-3 w-1.5 rounded-[1px] bg-red-pencil" />
          contexto por encima del 70&nbsp;%
        </span>
      ) : null}
      <span className="flex items-center gap-1.5">
        {props.normal ? (
          <>
            <span aria-hidden className="h-2 w-5 rounded-[2px] bg-graphite/25" />
            lo que dura una normal
          </>
        ) : null}
        <Hint label="Cómo se lee">
          Cada barra es una sesión, más alta cuanto más costó; rayada si la issue sigue en curso. El
          punto es el merge.
        </Hint>
      </span>
    </>
  );
}

/** Los lunes y hoy, sobre su día. */
export function AxisLabels(props: { labels: Axis["labels"]; days: number }) {
  const n = props.days;
  return (
    <span aria-hidden className="type-tick relative block h-4 w-full text-graphite">
      {props.labels.map((l, i) => {
        const end = l.index / n > 0.85;
        return (
          <span
            key={l.index}
            className={cn(
              "absolute top-0 whitespace-nowrap",
              l.today && "today px-1",
              // En tableta el calendario es estrecho: una de cada dos, contando desde la última.
              (props.labels.length - 1 - i) % 2 === 1 && "@xl:@max-4xl:hidden",
            )}
            style={
              end
                ? { right: `${((n - 1 - l.index) / n) * 100}%` }
                : { left: `${(l.index / n) * 100}%` }
            }
          >
            {l.text}
          </span>
        );
      })}
    </span>
  );
}

/** Lista de trazos sobre un calendario común; en móvil, el calendario debajo de cada título. */
export function TraceList(props: { label: string; axis: Axis; children: ReactNode }) {
  return (
    <List
      label={props.label}
      columns="minmax(0, 1fr) minmax(180px, 34%) max-content"
      medium="minmax(0, 1fr) minmax(0, 26%) max-content"
      mobile="minmax(0, 1fr) max-content"
    >
      <ListHead keep>
        <span className="col-span-full @xl:col-span-1 @xl:col-start-2">
          <AxisLabels labels={props.axis.labels} days={props.axis.days.length} />
        </span>
      </ListHead>
      {props.children}
    </List>
  );
}

export function TraceGroup(props: { label: string; sum: string; children: ReactNode }) {
  return (
    <>
      <ListGroup>
        <span>{props.label}</span>
        <span className="num col-start-2 @xl:col-start-3">{props.sum}</span>
      </ListGroup>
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
}

/** Una issue con su trazo (visual-direction § El trazo de la issue); toda la fila abre su ficha. */
export function TraceRow(props: TraceRowProps) {
  const { item, axis } = props;
  return (
    <TraceLine
      head={
        <Link
          to="/work-items/$id"
          params={{ id: item.id }}
          className="font-strong text-pretty break-words no-underline group-hover:underline group-hover:underline-offset-3 after:absolute after:inset-0"
        >
          {props.title}
        </Link>
      }
      meta={props.meta}
      note={props.note}
      figure={
        <>
          <span className={cn("num block font-strong", !item.delivered && "pencil")}>
            {props.cost}
          </span>
          {props.times ? (
            <span className="type-caption num block text-red-pencil">{props.times}</span>
          ) : null}
          {props.costNote ? (
            <span className="type-caption num block text-graphite">{props.costNote}</span>
          ) : null}
        </>
      }
      lane={
        <TraceLane
          axis={axis}
          bars={props.bars}
          marks={marksOf(item.unit?.milestones ?? null, axis.days)}
          delivered={item.delivered}
          band={normalBand(props.bars, item.unit, axis.days.length)}
        />
      }
    />
  );
}

/** La fila de una lista de trazos: título, datos y nota; calendario; cifra. */
export function TraceLine(props: {
  head: ReactNode;
  meta: string;
  note?: string | null;
  figure: ReactNode;
  lane: ReactNode;
}) {
  return (
    <ListRow interactive className="items-start">
      {/* En móvil sus piezas son filas de la rejilla: el título, a todo el ancho. */}
      <span className="contents min-w-0 @xl:block">
        <span className="col-span-full block">{props.head}</span>
        <span className="type-caption block break-words text-graphite">{props.meta}</span>
        {props.note ? (
          <span className="handwritten type-caption order-1 col-span-full block text-pretty">
            {props.note}
          </span>
        ) : null}
      </span>
      <span className="col-start-2 row-start-2 @xl:col-start-3 @xl:row-start-1">
        {props.figure}
      </span>
      <span className="col-span-full min-w-0 @xl:col-span-1 @xl:col-start-2 @xl:row-start-1">
        {props.lane}
      </span>
    </ListRow>
  );
}

/**
 * El dibujo del trazo: sesiones, línea base, merge y banda de lo normal sobre un eje de días. Las
 * sesiones de un día se reparten el ancho de su día: por muchas que haya, no invaden el siguiente.
 */
export function TraceLane(props: {
  axis: Axis;
  bars: readonly Bar[];
  marks: readonly Mark[];
  delivered: boolean;
  band?: { from: number; to: number } | null;
}) {
  const { band, delivered, marks } = props;
  const n = props.axis.days.length;
  const x = (i: number) => `${(i / n) * 100}%`;
  const span = (r: { from: number; to: number }) => ({
    left: x(r.from),
    width: `${((r.to + 1 - r.from) / n) * 100}%`,
  });
  const base = baseline(props.bars, n, delivered);
  const merge = marks.find((m) => m.kind === "merge");
  const days = [...new Set(props.bars.map((b) => b.index))];
  return (
    <span className="block">
      <span data-chart className="relative block" style={{ height: LANE }} aria-hidden>
        <span className="absolute inset-x-0 border-t border-rule" style={{ bottom: BASE }} />
        {band ? (
          <span
            className="absolute h-2 rounded-[2px] bg-graphite/25"
            style={{ bottom: BASE - 4, ...span(band) }}
          />
        ) : null}
        {base ? (
          <span
            className={cn(
              "absolute border-t-2",
              delivered ? "border-ink" : "border-dashed border-graphite",
            )}
            style={{ bottom: BASE - 1, ...span(base) }}
          />
        ) : null}
        {days.map((day) => (
          <span
            key={day}
            className="absolute flex items-end justify-center gap-px px-px"
            style={{ left: x(day), width: `${100 / n}%`, bottom: BASE + 1 }}
          >
            {props.bars
              .filter((b) => b.index === day)
              .map((b) => (
                <span
                  key={b.stack}
                  className={cn(
                    "max-w-1.5 min-w-px flex-1 rounded-t-[1px]",
                    b.highContext ? "bg-red-pencil" : delivered ? "bg-ink" : "hatch-fine",
                  )}
                  style={{ height: Math.max(4, Math.round(b.height * (LANE - BASE - 2))) }}
                />
              ))}
          </span>
        ))}
        {merge ? (
          <span
            className="absolute size-2.5 -translate-x-1/2 rounded-full bg-ink"
            style={{ bottom: BASE - 5, left: `min(${x(merge.index + 1)}, 100% - 5px)` }}
          />
        ) : null}
      </span>
      <span className="sr-only">
        {props.bars.length === 1 ? "1 sesión" : `${props.bars.length} sesiones`}:{" "}
        {props.bars.map((b) => b.label).join("; ")}
        {marks.length > 0 ? `. ${marks.map((m) => m.label).join(", ")}.` : ""}
      </span>
    </span>
  );
}
