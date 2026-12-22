import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { FilterBar } from "../components/filters.tsx";
import { AxisLabels } from "../components/issue-trace.tsx";
import { List, ListGroup, ListHead, ListRow } from "../components/list.tsx";
import {
  type Detail,
  DetailBlock,
  DetailRow,
  Empty,
  ListDetail,
  LoadFailed,
  Loading,
  PageHeader,
  Section,
} from "../components/page.tsx";
import { Segmented } from "../components/ui/segmented.tsx";
import { Term } from "../components/ui/tooltip.tsx";
import { cn } from "../lib/utils.ts";
import { formatEuros, madridDate } from "../locale.ts";
import {
  type AmountMode,
  areaNote,
  averageCell,
  hoursCell,
  type PeriodFilter,
  type ProjectSpend,
  type ProjectsDashboard,
  periodOptions,
  periodQuery,
  projectNote,
  projectsContext,
  projectsLead,
  projectsTitle,
  rateCell,
  reportLabel,
  type Strip,
  strip,
  stripAmounts,
  stripMax,
  stripText,
  taskLabel,
  toolsLine,
  visibleTasks,
} from "./projects-model.ts";

/** Filtros de Proyectos en la URL (router.tsx). */
export interface ProjectsSearch {
  readonly period?: "previous" | "quarter";
  readonly mode?: "api";
  /** El proyecto del detalle; sin él, el primero. */
  readonly project?: string;
}

/**
 * Proyectos (D20, visual-direction § Proyectos): el libro mayor del área. Cada proyecto con su
 * gasto por día, gasto, horas e IA por hora; a la derecha, el detalle del elegido. «Por persona» y
 * el enlace al informe llegan solo a los managers (D10, D198): la API no los da al resto.
 */
export function ProjectsScreen() {
  const { api } = useApp();
  const search = useSearch({ strict: false }) as ProjectsSearch;
  const go = useNavigate();
  const navigate = (next: { [K in keyof ProjectsSearch]?: ProjectsSearch[K] | undefined }) =>
    void go({
      to: "/projects",
      search: Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)),
      resetScroll: false,
    });
  const today = madridDate(new Date());
  const filter: PeriodFilter = search.period ?? "month";
  const period = periodQuery(filter, today);
  const mode: AmountMode = search.mode ?? "cost";
  const dashboard = useQuery({
    queryKey: ["dashboards", "projects", period, mode],
    queryFn: async () =>
      unwrap(await api.GET("/v1/dashboards/projects", { params: { query: { period, mode } } })),
    placeholderData: (previous) => previous,
  });
  const data = dashboard.data;
  return (
    <>
      <PageHeader
        context={data ? projectsContext(data) : "Proyectos"}
        title={data ? projectsTitle(data) : "Proyectos"}
        lead={(data && projectsLead(data)) ?? undefined}
      />
      <FilterBar>
        <Segmented
          label="Periodo"
          value={filter}
          options={periodOptions(today)}
          onChange={(id) => navigate({ ...search, period: id === "month" ? undefined : id })}
        />
        <Segmented
          label="Cifra"
          value={mode}
          options={[
            { id: "cost", label: "Coste" },
            { id: "api", label: "Tarifa API" },
          ]}
          onChange={(id) => navigate({ ...search, mode: id === "api" ? id : undefined })}
        />
      </FilterBar>
      {dashboard.error ? (
        <Section title="Proyectos">
          <LoadFailed what="los proyectos" onRetry={() => void dashboard.refetch()} />
        </Section>
      ) : !data ? (
        <Section title="Proyectos">
          <Loading />
        </Section>
      ) : (
        <ProjectsSection
          data={data}
          chosen={search.project ?? null}
          onChoose={(id) => navigate({ ...search, project: id ?? undefined })}
        />
      )}
    </>
  );
}

/** Las columnas que en móvil van en la línea de debajo del nombre. */
const WIDE = "@max-xl:hidden";
/** La tira de días y la comparación solo caben con mucha página (`beside` en `List`). */
const WIDER = "@max-beside:hidden";

function ProjectsSection(props: {
  data: ProjectsDashboard;
  chosen: string | null;
  onChoose: (id: string | null) => void;
}) {
  const { data } = props;
  if (data.clients.length === 0) {
    return (
      <Section title="Proyectos">
        <Empty
          message={
            data.unattributed.events > 0
              ? `Hay ${formatEuros(data.unattributed.amountEur)} sin imputar.`
              : "Ningún proyecto tiene uso de IA en este periodo."
          }
        />
      </Section>
    );
  }
  const s = strip(data);
  const max = stripMax(data, s);
  const all = data.clients.flatMap((c) => c.projects.map((project) => ({ client: c, project })));
  const shown = all.find((x) => x.project.id === props.chosen) ?? all[0];
  return (
    <ListDetail
      detail={shown ? projectDetail(data, shown.client, shown.project) : null}
      open={props.chosen !== null}
      onClose={() => props.onChoose(null)}
    >
      <Section flush title="Por cliente" aside="De más a menos IA por hora">
        <List
          beside
          label="Proyectos por cliente"
          columns="minmax(0, 1fr) minmax(130px, 20%) max-content max-content max-content max-content"
          medium="minmax(0, 1fr) max-content max-content max-content"
          mobile="minmax(0, 1fr) max-content"
        >
          <ListHead>
            <span>Proyecto</span>
            <span className={WIDER}>
              <AxisLabels labels={s.labels} days={s.starts.length} />
            </span>
            <span className="num">{data.mode === "api" ? "Tarifa API" : "Gasto"}</span>
            <span className="num">Horas</span>
            <span className="num">
              <Term hint="El gasto en IA entre las horas de Redmine. En rojo, más de un 30 % sobre la media del área.">
                IA por hora
              </Term>
            </span>
            <span className={cn("num", WIDER)}>Media</span>
          </ListHead>
          {data.clients.map((c) => (
            <ClientGroup key={c.id} client={c}>
              {c.projects.map((p) => (
                <ProjectRow
                  key={p.id}
                  data={data}
                  project={p}
                  strip={s}
                  max={max}
                  on={p.id === shown?.project.id}
                  chosen={p.id === props.chosen}
                  onChoose={() => props.onChoose(p.id)}
                />
              ))}
            </ClientGroup>
          ))}
          <Totals data={data} />
        </List>
      </Section>
    </ListDetail>
  );
}

/** Al pie: lo que no tiene proyecto y el área entera. */
function Totals(props: { data: ProjectsDashboard }) {
  const { area, unattributed } = props.data;
  const note = areaNote(props.data);
  return (
    <>
      <ListGroup>
        <span className="@beside:col-span-2">Área</span>
        <span className={cn("num", WIDE)}>{formatEuros(area.amountEur)}</span>
        <span className={cn("num", WIDE)}>{hoursCell(area.hours)}</span>
        <Rate value={area.eurPerHour} />
      </ListGroup>
      {note ? (
        <ListRow className="py-2">
          <span className="type-caption col-span-full text-graphite">{note}</span>
        </ListRow>
      ) : null}
      {unattributed.events > 0 ? (
        <ListRow>
          <span className="@beside:col-span-2">
            <Term hint="Usos sin tarea de Redmine: cada persona los asigna en Horas.">
              Sin imputar
            </Term>
          </span>
          <span className="num">{formatEuros(unattributed.amountEur)}</span>
        </ListRow>
      ) : null}
    </>
  );
}

/** La IA por hora; en móvil, sin cabecera de columna, lleva la unidad. */
function Rate(props: { value: string | null; high?: boolean }) {
  return (
    <span
      className={cn(
        "num font-strong",
        props.high && "text-red-pencil",
        props.value === null && "font-normal text-graphite",
      )}
    >
      {rateCell(props.value)}
      {props.value === null ? null : <span className="@xl:hidden">/h</span>}
    </span>
  );
}

type Client = ProjectsDashboard["clients"][number];

function ClientGroup(props: { client: Client; children: ReactNode }) {
  const { client: c } = props;
  return (
    <>
      <ListGroup>
        <span className="truncate @beside:col-span-2" title={c.name}>
          {c.name}
        </span>
        <span className="num">{formatEuros(c.amountEur)}</span>
      </ListGroup>
      {props.children}
    </>
  );
}

function ProjectRow(props: {
  data: ProjectsDashboard;
  project: ProjectSpend;
  strip: Strip;
  max: number;
  /** Es el del detalle. */
  on: boolean;
  /** Se ha elegido a propósito (con poco ancho, su panel está abierto). */
  chosen: boolean;
  onChoose: () => void;
}) {
  const { data, project: p } = props;
  const amounts = stripAmounts(props.strip, p.days);
  const provisional = data.status === "open";
  return (
    <ListRow
      interactive
      selected={props.on}
      className={cn("items-center", !props.chosen && "@max-4xl:bg-transparent")}
    >
      <span className="min-w-0">
        {/* El botón cubre la fila entera: se pulsa en cualquier punto y el foco es uno solo. */}
        <button
          type="button"
          aria-pressed={props.chosen}
          title={p.name}
          onClick={props.onChoose}
          className="line-clamp-1 cursor-pointer text-left break-words after:absolute after:inset-0 @xl:line-clamp-2"
        >
          {p.name}
        </button>
        <span className="type-caption block text-graphite @xl:hidden">
          {formatEuros(p.amountEur)}
          {Number(p.hours) > 0 ? ` en ${hoursCell(p.hours)}` : ""}
        </span>
      </span>
      <span className={WIDER}>
        <span
          aria-hidden
          data-chart
          className="grid h-7 items-end gap-px border-b border-rule"
          style={{ gridTemplateColumns: `repeat(${amounts.length}, minmax(0, 1fr))` }}
        >
          {amounts.map((v, i) => (
            <span
              key={props.strip.starts[i]}
              className={cn("rounded-t-[1px]", v > 0 && (provisional ? "hatch-fine" : "bg-ink"))}
              style={{ height: v > 0 ? Math.max(2, (v / props.max) * 26) : 0 }}
            />
          ))}
        </span>
        <span className="sr-only">{stripText(p.days)}</span>
      </span>
      <span className={cn("num", WIDE)}>{formatEuros(p.amountEur)}</span>
      <span className={cn("num", WIDE)}>{hoursCell(p.hours)}</span>
      <Rate value={p.eurPerHour} high={p.high} />
      <span className={cn("num text-graphite", p.high && "text-red-pencil", WIDER)}>
        {averageCell(p.overAverage)}
      </span>
    </ListRow>
  );
}

/** El detalle: qué ha cambiado, por tarea de Redmine, sus issues con más gasto y, a un manager, por persona. */
const projectDetail = (data: ProjectsDashboard, client: Client, p: ProjectSpend): Detail => {
  const note = projectNote(p.notes);
  const tasks = visibleTasks(p);
  return {
    key: p.id,
    title: p.name,
    context: (
      <span className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span>{client.name}</span>
        {data.report ? (
          <Link
            to="/reports"
            search={{ client: client.id, period: data.report.period }}
            className="link"
            aria-label={`${reportLabel(data.report)} de ${client.name}`}
          >
            {reportLabel(data.report)}
          </Link>
        ) : null}
      </span>
    ),
    body: (
      <>
        {note ? <p className="handwritten mb-4 text-pretty">{note}</p> : null}
        {tasks.length > 0 ? (
          <DetailBlock title="Por tarea de Redmine">
            {tasks.map((t) => (
              <DetailRow
                key={t.id ?? "none"}
                label={taskLabel(t)}
                sub={
                  Number(t.hours) > 0
                    ? `${hoursCell(t.hours)}${t.eurPerHour === null ? "" : `, ${formatEuros(t.eurPerHour)} por hora`}`
                    : undefined
                }
                red={t.high}
                value={formatEuros(t.amountEur)}
              />
            ))}
          </DetailBlock>
        ) : null}
        {p.workItems.length > 0 ? (
          <DetailBlock title="Issues con más gasto">
            {p.workItems.map((w) => (
              <DetailRow
                key={w.id}
                label={
                  <Link to="/work-items/$id" params={{ id: w.id }} className="link">
                    {w.title}
                  </Link>
                }
                sub={`#${w.number}, ${toolsLine(w)}`}
                value={formatEuros(w.amountEur)}
              />
            ))}
          </DetailBlock>
        ) : null}
        {p.persons && p.persons.length > 0 ? (
          <DetailBlock title="Por persona">
            {p.persons.map((x) => (
              <DetailRow
                key={x.id}
                label={
                  <Link to="/" search={{ person: x.id }} className="link">
                    {x.name}
                  </Link>
                }
                value={formatEuros(x.amountEur)}
              />
            ))}
          </DetailBlock>
        ) : null}
      </>
    ),
  };
};
