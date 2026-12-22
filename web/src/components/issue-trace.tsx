import { Link } from "@tanstack/react-router";
import { MessageSquareText } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../lib/utils.ts";
import { timesShort } from "../screens/work-unit-text.ts";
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
import { Hint, Term } from "./ui/tooltip.tsx";

/** Alto del trazo y de lo que va bajo su línea base, en px. */
const LANE = 40;
const BASE = 7;

/**
 * Leyenda: solo lo que sale en el dibujo y no se explica solo. Qué es cada barra, en la ayuda.
 */
export function TraceLegend(props: { high: boolean; normal: boolean }) {
  return (
    // En móvil no hay calendario que explicar.
    <span className="flex flex-wrap items-center gap-x-4 gap-y-1 @max-xl:hidden">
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
    </span>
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

/** Los nombres de las columnas de cifras: las de en medio solo salen en una página ancha. */
const WIDE = "@max-4xl:hidden";

/**
 * Lista de trazos sobre un calendario común. Cada dato en su columna y dos líneas por fila como
 * mucho: lo que haya que explicar está en el detalle. En móvil quedan el título, sus datos y el coste.
 */
export function TraceList(props: {
  label: string;
  axis: Axis;
  /** Con de quién es, en su columna. */
  who?: boolean;
  /** Columnas de cifras entre el trazo y el coste. */
  numbers?: readonly ReactNode[];
  /** Con cuántas veces lo normal cuesta. */
  times?: boolean;
  children: ReactNode;
}) {
  const numbers = props.numbers ?? [];
  const columns = [
    "minmax(0, 1fr)",
    ...(props.who ? ["minmax(0, 150px)"] : []),
    "minmax(140px, 22%)",
    ...numbers.map(() => "max-content"),
    "max-content",
    ...(props.times ? ["max-content"] : []),
  ];
  return (
    <List
      label={props.label}
      columns={columns.join(" ")}
      medium="minmax(0, 1fr) minmax(0, 28%) max-content"
      mobile="minmax(0, 1fr) max-content"
    >
      <ListHead>
        <span>Issue</span>
        {props.who ? <span className={WIDE}>Quién</span> : null}
        <AxisLabels labels={props.axis.labels} days={props.axis.days.length} />
        {numbers.map((head, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: columnas fijas.
          <span key={i} className={cn("num", WIDE)}>
            {head}
          </span>
        ))}
        <span className="num">Coste</span>
        {props.times ? (
          <span className={cn("num", WIDE)}>
            <Term hint="Cuántas veces la mediana de las issues entregadas de su tipo. En rojo, más del doble.">
              Normal
            </Term>
          </span>
        ) : null}
      </ListHead>
      {props.children}
    </List>
  );
}

export function TraceGroup(props: {
  label: string;
  sum: string;
  /** La lista lleva la columna de lo normal, detrás del coste. */
  times?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <ListGroup>
        <span>{props.label}</span>
        <span className={cn("num col-start-[-2]", props.times && "@4xl:col-start-[-3]")}>
          {props.sum}
        </span>
      </ListGroup>
      {props.children}
    </>
  );
}

export interface TraceRowProps {
  readonly item: TraceItem;
  readonly title: string;
  readonly meta: string;
  /** De quién es («Tú y Ana Usuaria»): su columna o, si no cabe, delante de los datos. */
  readonly who?: string | null;
  /** El coste como se ve («31,40 €»). */
  readonly cost: string;
  /** Bajo el coste («de 40,10 €»), si otras personas gastaron en ella. */
  readonly costNote?: string | null;
  /** Lo que hay que saber de ella, tras un icono: la explicación entera está en su ficha. */
  readonly note: string | null;
  readonly bars: readonly Bar[];
  readonly axis: Axis;
}

/** Una issue con su trazo (visual-direction § El trazo de la issue); toda la fila abre su ficha. */
export function TraceRow(props: TraceRowProps) {
  const { item, axis } = props;
  const high = item.sessions.filter((s) => s.highContext).length;
  const times = item.unit?.timesNormal ?? null;
  return (
    <TraceLine
      head={
        <Link
          to="/work-items/$id"
          params={{ id: item.id }}
          title={props.title}
          className="truncate font-strong no-underline group-hover:underline group-hover:underline-offset-3 after:absolute after:inset-0"
        >
          {props.title}
        </Link>
      }
      note={props.note}
      meta={props.meta}
      who={props.who}
      numbers={[
        <Num key="sessions" name="Sesiones">
          {high > 0 ? (
            <>
              <span className="text-red-pencil">{high}</span>
              <span className="sr-only"> por encima del 70 % de contexto, de </span>
              <span aria-hidden className="text-graphite">
                /
              </span>
            </>
          ) : null}
          {item.sessions.length}
        </Num>,
      ]}
      cost={<span className={cn("font-strong", !item.delivered && "pencil")}>{props.cost}</span>}
      costNote={props.costNote}
      times={
        times === null ? null : (
          <span className={item.unit?.expensive ? "text-red-pencil" : "text-graphite"}>
            {timesShort(times)}
            <span className="sr-only"> lo normal</span>
          </span>
        )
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

/** Las columnas de cifras de una lista de issues. */
export const ISSUE_NUMBERS: readonly ReactNode[] = [
  <Term
    key="sessions"
    hint="En rojo, las que tuvieron 3 o más llamadas por encima del 70 % de contexto."
  >
    Sesiones
  </Term>,
];

/** Una cifra de una columna, con su nombre para quien no ve la cabecera. */
export function Num(props: { name: string; red?: boolean; children: ReactNode }) {
  return (
    <span className={props.red ? "text-red-pencil" : undefined}>
      <span className="sr-only">{props.name}: </span>
      {props.children}
    </span>
  );
}

/** La fila de una lista de trazos: qué es, de quién, su calendario y sus cifras. */
export function TraceLine(props: {
  head: ReactNode;
  meta: string;
  who?: string | null | undefined;
  note?: string | null;
  numbers?: readonly ReactNode[];
  cost: ReactNode;
  costNote?: string | null | undefined;
  /** `undefined`: la lista no lleva esa columna. */
  times?: ReactNode | undefined;
  lane: ReactNode;
}) {
  const { who, times, costNote } = props;
  const meta = who ? `${who}, ${props.meta}` : props.meta;
  return (
    <ListRow interactive className="items-center">
      <span className="min-w-0">
        <span className="flex min-w-0 items-center gap-1.5">
          {props.head}
          {props.note ? (
            <span className="relative z-10 flex flex-none">
              <Hint label="Qué pasó" icon={<MessageSquareText aria-hidden className="size-3.5" />}>
                {props.note}
              </Hint>
            </span>
          ) : null}
        </span>
        <span className="type-caption block truncate text-graphite" title={meta}>
          {who ? <span className="@4xl:hidden">{who}, </span> : null}
          {props.meta}
        </span>
      </span>
      {who === undefined ? null : (
        <span className={cn("truncate", WIDE)} title={who ?? undefined}>
          {who}
        </span>
      )}
      <span className="min-w-0 @max-xl:hidden">{props.lane}</span>
      {(props.numbers ?? []).map((n, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: columnas fijas.
        <span key={i} className={cn("num", WIDE)}>
          {n}
        </span>
      ))}
      <span className="num">
        <span className="block">{props.cost}</span>
        {times ? <span className="type-caption block @4xl:hidden">{times}</span> : null}
        {costNote ? (
          <span className={cn("type-caption block text-graphite", times && "@max-4xl:hidden")}>
            {costNote}
          </span>
        ) : null}
      </span>
      {times === undefined ? null : <span className={cn("num", WIDE)}>{times ?? "—"}</span>}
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
