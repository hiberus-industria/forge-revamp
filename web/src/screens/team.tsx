import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import { unwrap } from "../api/client.ts";
import { reading } from "../api/reading.ts";
import { useApp, useCurrentMe } from "../app-context.tsx";
import { FilterBar } from "../components/filters.tsx";
import { INKS, REST_INK } from "../components/inks.ts";
import { relativeTraces } from "../components/issue-trace.ts";
import { Num, TraceLane, TraceLegend, TraceLine, TraceList } from "../components/issue-trace.tsx";
import {
  Columns,
  Empty,
  INSET,
  LoadFailed,
  Loading,
  PageHeader,
  Section,
} from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { Segmented } from "../components/ui/segmented.tsx";
import { Table, TableCell, TableGroup, TableHead, TableRow } from "../components/ui/table.tsx";
import { Hint, Term } from "../components/ui/tooltip.tsx";
import { isManager } from "../layout/navigation.ts";
import { cn } from "../lib/utils.ts";
import { formatEuros, madridDate } from "../locale.ts";
import {
  byMonth,
  type Cell,
  type Table as Figures,
  type Finding,
  type FindingBar,
  findingBars,
  findingNote,
  findingTitle,
  hasReference,
  mixTable,
  normalRows,
  personTable,
  type TeamDashboard,
  type TeamPeriod,
  type TypicalRow,
  teamContext,
  teamLead,
  teamPeriodOptions,
  teamPeriodQuery,
  teamTitle,
  toolTable,
  typeMatrix,
  typeName,
  typicalFigures,
  typicalPair,
  typicalRef,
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
 * Equipo (D91, D93; visual-direction § Equipo), para la retro: el hallazgo del periodo con los
 * trazos que lo prueban, las cifras por tipo, herramienta y persona y, al lado, los demás hallazgos.
 * Las comparaciones entre personas llegan solo a los managers (D92): la API no se las da al resto.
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
  const { data, failed } = reading(dashboard);
  const filtered = client !== undefined || tool !== undefined || person !== undefined;
  const facets = data?.facets;
  const clear = () => navigate(search.period ? { period: search.period } : {});
  return (
    <>
      <PageHeader
        context={data ? teamContext(data) : null}
        title={data ? teamTitle(data, filtered) : failed ? "Equipo" : null}
        lead={data ? teamLead(data) : null}
      />
      <FilterBar
        onClear={clear}
        facets={[
          {
            label: "Cliente",
            all: "Todos los clientes",
            missing: "Cliente sin entregas",
            value: client,
            options: (facets?.clients ?? []).map((c) => ({ value: c.id, label: c.name })),
            onChange: (v) => navigate({ ...search, client: v }),
          },
          {
            label: "Herramienta",
            all: "Todas las herramientas",
            missing: tool ? toolName(tool) : "",
            value: tool,
            options: (facets?.toolKinds ?? []).map((t) => ({ value: t, label: toolName(t) })),
            onChange: (v) => navigate({ ...search, tool: v }),
          },
          ...(manager
            ? [
                {
                  label: "Persona",
                  all: "Todo el equipo",
                  missing: "Persona sin entregas",
                  value: person,
                  options: (facets?.persons ?? []).map((p) => ({ value: p.id, label: p.name })),
                  onChange: (v: string | undefined) => navigate({ ...search, person: v }),
                },
              ]
            : []),
        ]}
      >
        <Segmented
          label="Periodo"
          value={filter}
          options={teamPeriodOptions(today)}
          onChange={(id) => navigate({ ...search, period: id === "quarter" ? undefined : id })}
        />
      </FilterBar>
      {failed ? (
        <Section title="Equipo">
          <LoadFailed what="las cifras del equipo" onRetry={() => void dashboard.refetch()} />
        </Section>
      ) : !data ? (
        <Section title="Equipo">
          <Loading />
        </Section>
      ) : data.delivered === 0 ? (
        <>
          <Section title={filtered ? "Nada con estos filtros" : "Mientras tanto"}>
            <Empty
              message={
                filtered
                  ? "Quita alguno para ver las demás issues entregadas."
                  : "Lo que está en curso se sigue en Issues."
              }
              action={
                filtered ? (
                  <Button onClick={clear}>Limpiar los filtros</Button>
                ) : (
                  <Button asChild>
                    <Link to="/work-items" search={{ scope: "team" }}>
                      Ver las del equipo
                    </Link>
                  </Button>
                )
              }
            />
          </Section>
          <PersonsSection data={data} />
        </>
      ) : (
        <TeamFigures data={data} />
      )}
    </>
  );
}

/** Lo que hay que enseñar: los trazos, las cifras y, al lado, los demás hallazgos y los modelos. */
function TeamFigures(props: { data: TeamDashboard }) {
  const { data } = props;
  const pair = typicalPair(data);
  const normal = normalRows(data);
  const tools = toolTable(data);
  const reference = hasReference(data);
  const others = data.findings.slice(1);
  const aside =
    others.length > 0 || reference ? (
      <>
        {others.map((f) => (
          <FindingSection key={f.rule} finding={f} data={data} />
        ))}
        {reference ? <MixSection data={data} /> : null}
      </>
    ) : null;
  const main = (
    <>
      {pair ? (
        <TypicalSection title={pair.title} rows={pair.rows} />
      ) : normal.length > 0 ? (
        <TypicalSection title="Una issue normal de cada tipo" rows={normal} />
      ) : null}
      {reference ? <TypesSection data={data} /> : <MissingSection data={data} />}
      {tools ? (
        <Section flush title={tools.title} aside={<Hint label="Qué cuenta">{tools.note}</Hint>}>
          <FiguresTable table={tools} />
        </Section>
      ) : null}
      <PersonsSection data={data} />
    </>
  );
  return aside ? <Columns aside={aside}>{main}</Columns> : main;
}

/** Issues típicas sobre un eje relativo, «día 1 … día 8» (11 § 5.3); cada una abre su ficha. */
function TypicalSection(props: { title: string; rows: readonly TypicalRow[] }) {
  const traces = relativeTraces(props.rows.map((r) => r.issue));
  return (
    <Section
      flush
      title={props.title}
      aside={
        <TraceLegend
          high={props.rows.some((r) => r.issue.sessions.some((s) => s.highContext))}
          normal={false}
        />
      }
    >
      <TraceList label={props.title} axis={traces.axis} numbers={["Días", "Rondas"]}>
        {props.rows.map((r) => {
          const trace = traces.rows.get(r.issue.id);
          return (
            <TraceLine
              key={r.key}
              head={
                <Link
                  to="/work-items/$id"
                  params={{ id: r.issue.id }}
                  title={r.label}
                  className="truncate no-underline group-hover:underline group-hover:underline-offset-3 after:absolute after:inset-0"
                >
                  {r.label}
                </Link>
              }
              meta={typicalRef(r.issue)}
              numbers={typicalFigures(r.issue).map(([name, value]) => (
                <Num key={name} name={name}>
                  {value}
                </Num>
              ))}
              cost={<span className="font-strong">{formatEuros(r.issue.costEur)}</span>}
              lane={
                <TraceLane
                  axis={traces.axis}
                  bars={trace?.bars ?? []}
                  marks={trace?.marks ?? []}
                  delivered
                />
              }
            />
          );
        })}
      </TraceList>
    </Section>
  );
}

function FindingSection(props: { finding: Finding; data: TeamDashboard }) {
  const { finding: f, data } = props;
  const bars = findingBars(f, data);
  return (
    <Section title={findingTitle(f, data)}>
      {byMonth(f) ? <MonthColumns bars={bars} /> : <GroupBars bars={bars} />}
      <p className="type-caption mt-3 text-pretty text-graphite">{findingNote(f)}</p>
    </Section>
  );
}

/** El grupo del que habla el título, en tinta; el otro, en gris. */
const barInk = (strong: boolean): string => (strong ? "bg-ink" : "bg-graphite/50");

/** Una columna por mes: las del periodo, en tinta; las del anterior, en gris. */
function MonthColumns(props: { bars: readonly FindingBar[] }) {
  return (
    <ul
      className="grid items-end gap-2"
      style={{ gridTemplateColumns: `repeat(${props.bars.length}, minmax(0, 1fr))` }}
    >
      {props.bars.map((b) => (
        <li key={b.key} className="flex min-w-0 flex-col">
          <span className="sr-only">{`${b.label}, ${b.sub}: `}</span>
          <span className="type-caption num text-left">{b.cost}</span>
          <span
            aria-hidden
            className={cn("mt-1 w-full max-w-10 rounded-t-[2px]", barInk(b.strong))}
            style={{ height: Math.max(2, Math.round(b.width * 72)) }}
          />
          <span aria-hidden className="type-tick border-t border-rule pt-1 text-graphite">
            {b.label.slice(0, 3).toLowerCase()}
          </span>
        </li>
      ))}
    </ul>
  );
}

function GroupBars(props: { bars: readonly FindingBar[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {props.bars.map((b) => (
        <li key={b.key}>
          <span className="flex items-baseline justify-between gap-3">
            <span>{b.label}</span>
            <span className="num font-strong">{b.cost}</span>
          </span>
          <span aria-hidden className="mt-1 flex h-2 rounded-[2px] bg-track">
            <span
              className={cn("rounded-[2px]", barInk(b.strong))}
              style={{ width: `${b.width * 100}%` }}
            />
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Cuántas lleva sobre las que hacen falta: un hueco por issue. */
function Progress(props: { n: number; of: number }) {
  return (
    <span
      aria-hidden
      className="grid h-2 gap-0.5"
      style={{ gridTemplateColumns: `repeat(${props.of}, minmax(0, 1fr))` }}
    >
      {Array.from({ length: props.of }, (_, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: huecos fijos, sin identidad propia
          key={i}
          className={cn("rounded-[1px]", i < props.n ? "bg-ink" : "bg-track")}
        />
      ))}
    </span>
  );
}

/** Lo que le falta a cada tipo o persona para tener cifras. */
function Counts(props: {
  label: string;
  of: number;
  items: readonly { readonly key: string; readonly name: ReactNode; readonly n: number }[];
}) {
  return (
    <ul
      aria-label={props.label}
      className={cn(INSET, "grid gap-x-10 gap-y-3 pb-5 @xl:grid-cols-2")}
    >
      {props.items.map((i) => (
        <li key={i.key}>
          <span className="mb-1 flex items-baseline justify-between gap-3">
            <span className="min-w-0">{i.name}</span>
            <span className="type-caption num text-graphite">
              {i.n} de {props.of}
            </span>
          </span>
          <Progress n={Math.min(i.n, props.of)} of={props.of} />
        </li>
      ))}
    </ul>
  );
}

/** Ningún tipo llega a la muestra: cuánto lleva cada uno, en lugar de tablas vacías. */
function MissingSection(props: { data: TeamDashboard }) {
  const { types, minSample } = props.data;
  return (
    <Section
      flush
      title="Cuánto falta para comparar"
      aside={`Con ${minSample} entregadas de un tipo salen sus cifras.`}
    >
      <Counts
        label="Cuánto falta para comparar"
        of={minSample}
        items={types.map((t) => ({
          key: typeName(t.type),
          name: typeName(t.type),
          n: t.delivered,
        }))}
      />
    </Section>
  );
}

/** Una cifra: en rojo, la que pasa su umbral; sin muestra, una raya. */
function Figure(props: { cell: Cell }) {
  const { cell } = props;
  if (cell.missing) {
    return (
      <span className="text-graphite">
        <span aria-hidden>—</span>
        <span className="sr-only">{cell.text}</span>
      </span>
    );
  }
  return <span className={cell.red ? "font-strong text-red-pencil" : undefined}>{cell.text}</span>;
}

/** Coste y ciclo, qué salió y cómo se trabajó: cada tipo de issue en su columna. */
function TypesSection(props: { data: TeamDashboard }) {
  const matrix = typeMatrix(props.data);
  return (
    <Section flush title="Por tipo de issue" aside="Medianas por issue">
      <Table aria-label="Por tipo de issue">
        <thead>
          <tr>
            <TableHead>
              <span className="sr-only">Medida</span>
            </TableHead>
            {matrix.types.map((t) => (
              <TableHead key={t.key} num>
                <span className="type-body block font-strong text-ink">{t.label}</span>
                <span className="@max-xl:hidden">{t.sub}</span>
                <span aria-hidden className="@xl:hidden">
                  {Number.parseInt(t.sub, 10)}
                </span>
              </TableHead>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.groups.map((g) => (
            <Fragment key={g.title}>
              <tr>
                <TableGroup colSpan={matrix.types.length + 1}>{g.title}</TableGroup>
              </tr>
              {g.rows.map((r) => (
                <TableRow key={r.label} className="has-[button]:hover:bg-transparent">
                  <TableCell className="py-2 align-top">
                    <Term hint={r.note}>{r.label}</Term>
                  </TableCell>
                  {r.cells.map((c, i) => (
                    <TableCell key={matrix.types[i]?.key} num className="py-2 align-top">
                      <Figure cell={c} />
                      {c.change ? (
                        <span
                          className={cn(
                            "type-caption block",
                            c.change.red ? "text-red-pencil" : "text-graphite",
                          )}
                        >
                          {c.change.text}
                        </span>
                      ) : null}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </Fragment>
          ))}
        </tbody>
      </Table>
      {matrix.missing ? (
        <p className={cn(INSET, "type-caption py-4 text-graphite")}>{matrix.missing}</p>
      ) : null}
    </Section>
  );
}

/** Tabla de cifras por fila (herramienta, persona); en móvil, solo la primera cifra y el resto debajo. */
function FiguresTable(props: {
  table: Figures;
  /** La etiqueta de cada fila como enlace (la tabla por persona). */
  link?: (key: string, label: string) => ReactNode;
}) {
  const { table } = props;
  const [first, ...columns] = table.head;
  return (
    <Table aria-label={table.title}>
      <thead>
        <tr>
          <TableHead>{first}</TableHead>
          {columns.map((h, i) => (
            <TableHead key={h} num wide={i > 0} className="whitespace-normal">
              {h}
            </TableHead>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((r) => (
          <TableRow key={r.key}>
            <TableCell>
              {props.link ? props.link(r.key, r.label) : r.label}
              {r.sub ? <span className="type-caption block text-graphite">{r.sub}</span> : null}
              <span className="type-caption block text-graphite @xl:hidden">
                {r.cells
                  .slice(1)
                  .flatMap((c, i) => (c.missing ? [] : [`${columns[i + 1]}: ${c.text}`]))
                  .join(", ")}
              </span>
            </TableCell>
            {r.cells.map((cell, i) => (
              <TableCell key={columns[i]} num wide={i > 0}>
                <Figure cell={cell} />
              </TableCell>
            ))}
          </TableRow>
        ))}
      </tbody>
    </Table>
  );
}

/**
 * «Feature por persona» (D92): las cifras de quien llega a la muestra y cuánto le falta al resto,
 * también a quien no ha entregado ninguna. Desde aquí se abre la semana de cada persona (D191).
 */
function PersonsSection(props: { data: TeamDashboard }) {
  const { persons, minSample } = props.data;
  if (!persons?.rows.length) return null;
  const table = personTable(persons);
  const person = (id: string, name: string) => (
    <Link to="/" search={{ person: id }} className="link">
      {name}
    </Link>
  );
  return (
    <Section
      flush
      title={table.title}
      aside={
        <Hint label="Qué cuenta">
          {table.note} Hacen falta {minSample} entregadas para tener cifras.
        </Hint>
      }
    >
      {table.rows.length > 0 ? <FiguresTable table={table} link={person} /> : null}
      {table.short.length > 0 ? (
        <div className={table.rows.length > 0 ? "pt-5" : undefined}>
          <Counts
            label="Personas sin cifras todavía"
            of={minSample}
            items={table.short.map((p) => ({ key: p.id, name: person(p.id, p.name), n: p.n }))}
          />
        </div>
      ) : null}
    </Section>
  );
}

/** El coste de cada tipo repartido por modelo y esfuerzo, en tonos de la tinta. */
function MixSection(props: { data: TeamDashboard }) {
  const mix = mixTable(props.data);
  const ink = (i: number) =>
    mix.hasRest && i === mix.legend.length - 1 ? REST_INK : (INKS[i] ?? REST_INK);
  return (
    <Section title="Modelo y esfuerzo" aside={<Hint label="Qué es el esfuerzo">{mix.note}</Hint>}>
      <ul aria-label="Modelo y esfuerzo" className="flex flex-col gap-3">
        {mix.rows.map((r) => (
          <li key={r.key}>
            <span className="flex items-baseline justify-between gap-4">
              <span>{r.label}</span>
              <span className="type-caption text-graphite">{r.high} alto o máximo</span>
            </span>
            <span aria-hidden className="mt-1 flex h-2.5 gap-0.5 overflow-hidden rounded-[2px]">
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
          </li>
        ))}
      </ul>
      <ul aria-hidden className="type-caption mt-3 flex flex-col gap-1">
        {mix.legend.map((label, i) => (
          <li key={label} className="flex items-center gap-2">
            <span className="size-2.5 flex-none rounded-[2px]" style={{ background: ink(i) }} />
            {label}
          </li>
        ))}
      </ul>
    </Section>
  );
}
