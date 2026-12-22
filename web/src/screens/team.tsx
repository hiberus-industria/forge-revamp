import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { unwrap } from "../api/client.ts";
import { useApp, useCurrentMe } from "../app-context.tsx";
import { Chip, Select, Toolbar } from "../components/filters.tsx";
import { INKS, REST_INK } from "../components/inks.ts";
import { relativeTraces } from "../components/issue-trace.ts";
import { TL, TraceLane, TraceLegend, TraceList } from "../components/issue-trace.tsx";
import { EmptyState, LoadFailed, PageHeader, Sheet, Sheets } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { isManager } from "../layout/navigation.ts";
import { cn } from "../lib/utils.ts";
import { madridDate } from "../locale.ts";
import {
  byMonth,
  type Cell,
  costTable,
  deliveredText,
  type Finding,
  type FindingBar,
  findingBars,
  findingNote,
  findingTitle,
  hasReference,
  missingText,
  mixTable,
  NO_REFERENCE,
  normalRows,
  outcomeTable,
  personTable,
  type Table,
  type TeamDashboard,
  type TeamPeriod,
  type TypicalRow,
  teamContext,
  teamLead,
  teamPeriodOptions,
  teamPeriodQuery,
  teamTitle,
  toolTable,
  typeName,
  typicalPair,
  typicalRef,
  typicalSummary,
  workTable,
} from "./team-model.ts";
import { toolName } from "./timesheet-model.ts";

/** Filtros de Equipo en la URL (router.tsx); sin periodo, 3 meses. */
export interface TeamSearch {
  readonly period?: "month" | "half";
  readonly client?: string;
  readonly tool?: string;
  /** Solo managers (D92): sin el rol se ignora. */
  readonly person?: string;
}

/**
 * Equipo (D91, D93; visual-direction § Equipo), para la retro: el hallazgo del periodo, los trazos
 * que lo prueban, lo normal de cada tipo y las cinco vistas. Las comparaciones entre personas llegan
 * solo a los managers (D92): la API no se las da al resto.
 */
export function TeamScreen() {
  const { api } = useApp();
  const manager = isManager(useCurrentMe());
  const search = useSearch({ strict: false }) as TeamSearch;
  const go = useNavigate();
  const navigate = (next: { [K in keyof TeamSearch]?: TeamSearch[K] | undefined }) =>
    void go({
      to: "/team",
      search: Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)),
      resetScroll: false,
    });
  const today = madridDate(new Date());
  const filter: TeamPeriod = search.period ?? "quarter";
  const period = teamPeriodQuery(filter, today);
  const { client, tool } = search;
  const person = manager ? search.person : undefined;
  const dashboard = useQuery({
    queryKey: ["dashboards", "team", period, client ?? null, tool ?? null, person ?? null],
    queryFn: async () =>
      unwrap(
        await api.GET("/v1/dashboards/team", {
          params: {
            query: {
              period,
              ...(client ? { clientId: client } : {}),
              ...(tool ? { tool } : {}),
              ...(person ? { personId: person } : {}),
            },
          },
        }),
      ),
    placeholderData: (previous) => previous,
  });
  const data = dashboard.data;
  const filtered = client !== undefined || tool !== undefined || person !== undefined;
  const facets = data?.facets;
  return (
    <>
      <PageHeader
        context={data ? teamContext(data) : "Equipo"}
        title={data ? teamTitle(data, filtered) : "Equipo"}
        lead={dashboard.error ? "No se pudo cargar Equipo." : data ? teamLead(data) : undefined}
      />
      <Toolbar>
        <fieldset aria-label="Periodo" className="flex gap-2">
          {teamPeriodOptions(today).map((o) => (
            <Chip
              key={o.id}
              on={filter === o.id}
              onClick={() => navigate({ ...search, period: o.id === "quarter" ? undefined : o.id })}
            >
              {o.label}
            </Chip>
          ))}
        </fieldset>
        <FacetSelect
          label="Cliente"
          all="Todos los clientes"
          missing="Cliente sin entregas"
          value={client}
          options={(facets?.clients ?? []).map((c) => ({ value: c.id, label: c.name }))}
          onChange={(v) => navigate({ ...search, client: v })}
        />
        <FacetSelect
          label="Herramienta"
          all="Todas las herramientas"
          missing={tool ? toolName(tool) : ""}
          value={tool}
          options={(facets?.toolKinds ?? []).map((t) => ({ value: t, label: toolName(t) }))}
          onChange={(v) => navigate({ ...search, tool: v })}
        />
        {manager ? (
          <FacetSelect
            label="Persona"
            all="Todo el equipo"
            missing="Persona sin entregas"
            value={person}
            options={(facets?.persons ?? []).map((p) => ({ value: p.id, label: p.name }))}
            onChange={(v) => navigate({ ...search, person: v })}
          />
        ) : null}
      </Toolbar>
      {dashboard.error ? (
        <Sheet title="Equipo">
          <LoadFailed what="las cifras del equipo" onRetry={() => void dashboard.refetch()} />
        </Sheet>
      ) : !data ? (
        <Sheet title="Equipo">
          <p className="text-graphite">Cargando…</p>
        </Sheet>
      ) : data.delivered === 0 ? (
        <NothingDelivered
          filtered={filtered}
          onClear={() => navigate(search.period ? { period: search.period } : {})}
        />
      ) : (
        <TeamSheets data={data} />
      )}
    </>
  );
}

/** Un filtro de la barra: «todos» y lo que hay entregado en el periodo. */
function FacetSelect(props: {
  label: string;
  all: string;
  /** Cómo se dice un valor de la URL que no está en el periodo. */
  missing: string;
  value: string | undefined;
  options: readonly { value: string; label: string }[];
  onChange: (value: string | undefined) => void;
}) {
  const { value, options } = props;
  const known = value === undefined || options.some((o) => o.value === value);
  return (
    <Select
      className="@max-[760px]:basis-52!"
      label={props.label}
      value={value ?? "*"}
      onChange={(v) => props.onChange(v === "*" ? undefined : v)}
      options={[
        { value: "*", label: props.all },
        ...options,
        ...(known || value === undefined ? [] : [{ value, label: props.missing }]),
      ]}
    />
  );
}

function NothingDelivered(props: { filtered: boolean; onClear: () => void }) {
  return (
    <Sheet title="Las cifras">
      {props.filtered ? (
        <EmptyState
          message="Sin issues entregadas con estos filtros, no hay nada que comparar."
          why="Prueba con otro periodo o quita los filtros."
          action={<Button onClick={props.onClear}>Quitar los filtros</Button>}
        />
      ) : (
        <EmptyState
          message="Sin issues entregadas, no hay nada que comparar."
          why="Coste y ciclo, qué salió, cómo se trabajó, modelo y esfuerzo, y por herramienta: todo sale de las issues entregadas."
        />
      )}
    </Sheet>
  );
}

function TeamSheets(props: { data: TeamDashboard }) {
  const { data } = props;
  const pair = typicalPair(data);
  const normal = normalRows(data);
  const others = data.findings.slice(1);
  const reference = hasReference(data);
  const tools = toolTable(data);
  return (
    <>
      <Sheets>
        {pair ? <TypicalSheet title={pair.title} rows={pair.rows} /> : null}
        {others.length > 0 ? (
          <div
            className={cn(
              "grid gap-6 @max-[760px]:grid-cols-1",
              others.length > 1 && "grid-cols-2",
            )}
          >
            {others.map((f) => (
              <FindingSheet key={f.rule} finding={f} data={data} />
            ))}
          </div>
        ) : null}
        {normal.length > 0 ? (
          <TypicalSheet title="Cómo es una issue normal de cada tipo" rows={normal} />
        ) : null}
        {reference ? null : <MissingSheet data={data} />}
      </Sheets>
      {reference || tools || data.persons?.rows.length ? (
        <>
          <h2 className="type-figure mt-12 mb-4">Las cifras</h2>
          <Sheets>
            {reference ? (
              <>
                <FiguresSheet table={costTable(data)} data={data} />
                <FiguresSheet table={outcomeTable(data)} data={data} />
                <FiguresSheet table={workTable(data)} data={data} />
                <MixSheet data={data} />
              </>
            ) : null}
            {tools ? <FiguresSheet table={tools} data={data} /> : null}
            {data.persons?.rows.length ? (
              <FiguresSheet
                table={personTable(data.persons, data.minSample)}
                data={data}
                link={(id, name) => (
                  <Link to="/" search={{ person: id }} className="underline-offset-3 underline">
                    {name}
                  </Link>
                )}
              />
            ) : null}
          </Sheets>
        </>
      ) : null}
    </>
  );
}

/** Provisional (algún mes abierto) a lápiz; definitivo, en tinta. */
const figureClass = (d: TeamDashboard, red = false): string => {
  if (red) return d.status === "open" ? "pencil-red" : "text-red-pencil";
  return d.status === "open" ? "pencil" : "ink";
};

function SheetNote(props: { children: ReactNode }) {
  return (
    <p className="pencil type-caption mt-4 max-w-[760px] whitespace-pre-line">{props.children}</p>
  );
}

/** Issues típicas sobre un eje relativo, «día 1 … día 8» (11 § 5.3). */
function TypicalSheet(props: { title: string; rows: readonly TypicalRow[] }) {
  const traces = relativeTraces(props.rows.map((r) => r.issue));
  return (
    <Sheet title={props.title} aside={<TraceLegend band={false} />}>
      <TraceList label={props.title} axis={traces.axis}>
        {props.rows.map((r) => {
          const trace = traces.rows.get(r.issue.id);
          return (
            <li key={r.key} className={cn(TL, "border-b border-rule last:border-b-0")}>
              <span className="flex min-w-0 flex-col py-3 pr-4">
                <span className="font-strong">{r.label}</span>
                <span className="type-caption text-graphite">{r.sub}</span>
                <Link
                  to="/work-items/$id"
                  params={{ id: r.issue.id }}
                  className="type-caption truncate text-graphite no-underline hover:underline"
                >
                  {typicalRef(r.issue)}
                </Link>
              </span>
              <TraceLane
                axis={traces.axis}
                bars={trace?.bars ?? []}
                marks={trace?.marks ?? []}
                delivered
              />
              <span className="pencil type-caption py-3 pl-4 @max-[760px]:pt-0 @max-[760px]:pl-0">
                {typicalSummary(r.issue)}
              </span>
            </li>
          );
        })}
      </TraceList>
    </Sheet>
  );
}

function FindingSheet(props: { finding: Finding; data: TeamDashboard }) {
  const { finding: f, data } = props;
  return (
    <Sheet title={findingTitle(f, data)}>
      {byMonth(f) ? (
        <MonthColumns bars={findingBars(f, data)} data={data} />
      ) : (
        <GroupBars bars={findingBars(f, data)} data={data} />
      )}
      <SheetNote>{findingNote(f)}</SheetNote>
    </Sheet>
  );
}

/** Una columna por mes: las del periodo, en tinta; las del anterior, en grafito. */
function MonthColumns(props: { bars: readonly FindingBar[]; data: TeamDashboard }) {
  return (
    <ul
      className="grid items-end gap-2"
      style={{ gridTemplateColumns: `repeat(${props.bars.length}, minmax(0, 1fr))` }}
    >
      {props.bars.map((b) => (
        <li key={b.key} className="flex min-w-0 flex-col">
          <span className="sr-only">{`${b.label}, ${b.sub}: `}</span>
          <span className={cn("type-caption num text-left", figureClass(props.data))}>
            {b.cost}
          </span>
          <span
            aria-hidden
            className={cn(
              "mt-1 w-full max-w-10 rounded-t-[2px]",
              b.strong ? "bg-ink" : "bg-graphite",
            )}
            style={{ height: Math.max(2, Math.round(b.width * 96)) }}
          />
          <span aria-hidden className="type-caption mt-1 border-t border-rule pt-1 text-graphite">
            {b.label.slice(0, 3).toLowerCase()}
          </span>
        </li>
      ))}
    </ul>
  );
}

function GroupBars(props: { bars: readonly FindingBar[]; data: TeamDashboard }) {
  const { bars, data } = props;
  return (
    <ul className="flex flex-col gap-4">
      {bars.map((b) => (
        <li key={b.key}>
          <span className="flex items-baseline justify-between gap-3">
            <span>{b.label}</span>
            <span className={cn("num font-strong", figureClass(data))}>{b.cost}</span>
          </span>
          <span aria-hidden className="my-1.5 flex h-2 rounded-[2px] bg-rule">
            <span
              className={cn("rounded-[2px]", b.strong ? "bg-ink" : "bg-graphite")}
              style={{ width: `${b.width * 100}%` }}
            />
          </span>
          <span className="type-caption text-graphite">{b.sub}</span>
        </li>
      ))}
    </ul>
  );
}

/** Ningún tipo llega a 10: cuánto lleva cada uno, en lugar de cinco vistas vacías. */
function MissingSheet(props: { data: TeamDashboard }) {
  const { types, minSample } = props.data;
  return (
    <Sheet title="Cuánto falta para comparar">
      <ul aria-label="Cuánto falta para comparar" className="flex flex-col">
        {types.map((t) => (
          <li
            key={typeName(t.type)}
            className={cn(TL, "items-center border-b border-rule last:border-b-0")}
          >
            <span className="flex flex-col py-3 pr-4">
              <span className="font-strong">{typeName(t.type)}</span>
              <span className="type-caption text-graphite">
                {deliveredText(t.delivered, t.type)} de {minSample}
              </span>
            </span>
            <span
              aria-hidden
              className="grid h-5 max-w-[420px] gap-1 @max-[760px]:h-4"
              style={{ gridTemplateColumns: `repeat(${minSample}, minmax(0, 1fr))` }}
            >
              {Array.from({ length: minSample }, (_, i) => (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: huecos fijos, sin identidad propia
                  key={i}
                  className={cn(
                    "rounded-[2px]",
                    i < t.delivered
                      ? "bg-ink"
                      : "shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--graphite)_50%,transparent)]",
                  )}
                />
              ))}
            </span>
            <span className="pencil type-caption py-3 pl-4 @max-[760px]:pt-2 @max-[760px]:pl-0">
              <span className="block">{NO_REFERENCE}</span>
              <span className="block">{missingText(t, minSample)}</span>
            </span>
          </li>
        ))}
      </ul>
      <SheetNote>
        Con {minSample} entregadas de un tipo salen aquí su coste, su ciclo, qué salió, cómo se
        trabajó y con qué modelo. Con menos, una sola issue cambiaría la cifra.
      </SheetNote>
    </Sheet>
  );
}

const CELL =
  "@max-[760px]:flex @max-[760px]:items-baseline @max-[760px]:justify-between @max-[760px]:gap-4 @max-[760px]:before:type-caption @max-[760px]:before:text-left @max-[760px]:before:whitespace-normal @max-[760px]:before:text-graphite @max-[760px]:before:content-[attr(data-label)]";
/** En móvil cada fila se apila: una cifra por línea con el nombre de su columna. */
const TABLE = cn(
  "w-full table-fixed border-collapse text-left [&_th]:font-normal",
  "[&_thead_th]:border-b [&_thead_th]:border-ink [&_thead_th]:pb-2 [&_thead_th]:align-bottom",
  "[&_tbody_tr]:border-b [&_tbody_tr]:border-rule [&_tbody_tr:last-child]:border-b-0",
  "[&_tbody_td]:py-3 [&_tbody_td]:pl-4 [&_tbody_th]:py-3",
  "@max-[760px]:block @max-[760px]:[&_thead]:sr-only @max-[760px]:[&_tbody]:block",
  "@max-[760px]:[&_tbody_tr]:block @max-[760px]:[&_tbody_tr]:py-3",
  "@max-[760px]:[&_tbody_td]:py-0.5 @max-[760px]:[&_tbody_td]:pl-0 @max-[760px]:[&_tbody_th]:block @max-[760px]:[&_tbody_th]:py-0",
);

function FigureCell(props: { cell: Cell; label: string; data: TeamDashboard }) {
  const { cell } = props;
  return (
    <td data-label={props.label} className={cn("num", CELL)}>
      <span className={cell.missing ? "pencil type-caption" : figureClass(props.data, cell.red)}>
        {cell.text}
      </span>
    </td>
  );
}

function FiguresSheet(props: {
  table: Table;
  data: TeamDashboard;
  /** La etiqueta de cada fila como enlace (la tabla por persona). */
  link?: (key: string, label: string) => ReactNode;
}) {
  const { table } = props;
  const [first, ...columns] = table.head;
  return (
    <Sheet title={table.title}>
      <table aria-label={table.title} className={TABLE}>
        <thead className="type-caption text-graphite">
          <tr>
            <th scope="col" className="w-[28%]">
              {first}
            </th>
            {columns.map((h, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: dos columnas pueden llamarse igual
              <th key={i} scope="col" className="num pl-4 whitespace-normal">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">
                <span className="block">{props.link ? props.link(r.key, r.label) : r.label}</span>
                {r.sub ? <span className="type-caption block text-graphite">{r.sub}</span> : null}
              </th>
              {r.cells.every((c) => c.missing) ? (
                <td
                  colSpan={r.cells.length}
                  className="text-center @max-[760px]:block @max-[760px]:text-left"
                >
                  <span className="pencil type-caption">{NO_REFERENCE}</span>
                </td>
              ) : (
                r.cells.map((cell, i) => (
                  <FigureCell
                    // biome-ignore lint/suspicious/noArrayIndexKey: una celda por columna, en orden
                    key={i}
                    cell={cell}
                    label={columns[i] ?? ""}
                    data={props.data}
                  />
                ))
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <SheetNote>{table.note}</SheetNote>
    </Sheet>
  );
}

/** Vista 4: el coste de cada tipo repartido por modelo y esfuerzo, en tintas. */
function MixSheet(props: { data: TeamDashboard }) {
  const mix = mixTable(props.data);
  const ink = (i: number) =>
    mix.hasRest && i === mix.legend.length - 1 ? REST_INK : (INKS[i] ?? REST_INK);
  return (
    <Sheet
      title="Modelo y esfuerzo"
      aside={
        <span className="flex flex-wrap gap-x-4">
          {mix.legend.map((label, i) => (
            <span key={label} className="flex items-center gap-1.5">
              <span
                aria-hidden
                className="inline-block size-3 rounded-[2px]"
                style={{ background: ink(i) }}
              />
              {label}
            </span>
          ))}
        </span>
      }
    >
      <table aria-label="Modelo y esfuerzo" className={TABLE}>
        <thead className="type-caption text-graphite">
          <tr>
            <th scope="col" className="w-[28%]">
              Tipo
            </th>
            <th scope="col" className="pl-4">
              Reparto del coste
            </th>
            <th scope="col" className="num w-[18%] pl-4">
              Alto o máximo
            </th>
          </tr>
        </thead>
        <tbody>
          {mix.rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{r.label}</th>
              <td className="@max-[760px]:block">
                <span aria-hidden className="flex h-3 w-full gap-0.5 overflow-hidden rounded-[2px]">
                  {r.parts.map((p, i) =>
                    p > 0 ? (
                      <span
                        key={mix.legend[i]}
                        className="h-full"
                        style={{ width: `${p * 100}%`, background: ink(i) }}
                      />
                    ) : null,
                  )}
                </span>
                <span className="sr-only">{r.text}</span>
              </td>
              <td data-label="Alto o máximo" className={cn("num", CELL)}>
                <span className={figureClass(props.data)}>{r.high}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <SheetNote>{mix.note}</SheetNote>
    </Sheet>
  );
}
