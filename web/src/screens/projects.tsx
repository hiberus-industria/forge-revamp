import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useId } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { FilterBar } from "../components/filters.tsx";
import { AxisLabels } from "../components/issue-trace.tsx";
import { List, ListGroup, ListHead, ListRow } from "../components/list.tsx";
import { Empty, INSET, LoadFailed, Loading, PageHeader, Section } from "../components/page.tsx";
import { Segmented } from "../components/ui/segmented.tsx";
import { Term } from "../components/ui/tooltip.tsx";
import { cn } from "../lib/utils.ts";
import { formatEuros, madridDate } from "../locale.ts";
import {
  type AmountMode,
  areaNote,
  hoursCell,
  issueRef,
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
  /** Proyecto desplegado bajo su fila. */
  readonly project?: string;
}

/**
 * Proyectos (D20, visual-direction § Proyectos): el libro mayor del área. Cada proyecto con su
 * gasto por día, gasto, horas e IA por hora; al pulsarlo, su detalle se abre debajo. «Por persona» y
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
          open={search.project ?? null}
          onToggle={(id) =>
            navigate({ ...search, project: search.project === id ? undefined : id })
          }
        />
      )}
    </>
  );
}

/** Las columnas que en móvil van en la línea de debajo del nombre. */
const WIDE = "@max-xl:hidden";
/** La tira de días solo cabe en la página ancha. */
const STRIP = "@max-4xl:hidden";

function ProjectsSection(props: {
  data: ProjectsDashboard;
  open: string | null;
  onToggle: (id: string) => void;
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
  const note = areaNote(data);
  return (
    <Section flush title="Por cliente" aside="De más a menos IA por hora">
      <List
        label="Proyectos por cliente"
        columns="minmax(0, 2.4fr) minmax(110px, 1fr) max-content max-content max-content"
        medium="minmax(0, 1fr) max-content max-content max-content"
        mobile="minmax(0, 1fr) max-content"
      >
        <ListHead>
          <span>Proyecto</span>
          <span className={STRIP}>
            <AxisLabels labels={s.labels} days={s.starts.length} />
          </span>
          <span className="num">{data.mode === "api" ? "Tarifa API" : "Gasto"}</span>
          <span className="num">Horas</span>
          <span className="num">
            <Term hint="El gasto en IA entre las horas de Redmine. En rojo, más de un 30 % sobre la media del área.">
              IA por hora
            </Term>
          </span>
        </ListHead>
        {data.clients.map((c) => (
          <ClientGroup key={c.id} data={data} client={c}>
            {c.projects.map((p) => (
              <ProjectRow
                key={p.id}
                data={data}
                project={p}
                strip={s}
                max={max}
                open={p.id === props.open}
                onToggle={() => props.onToggle(p.id)}
              />
            ))}
          </ClientGroup>
        ))}
        {data.unattributed.events > 0 ? (
          <ListGroup>
            <span className="font-normal @4xl:col-span-2">
              <Term hint="Usos sin tarea de Redmine: cada persona los asigna en Horas.">
                Sin imputar
              </Term>
            </span>
            <span className="num font-normal">{formatEuros(data.unattributed.amountEur)}</span>
          </ListGroup>
        ) : null}
        <ListRow className="border-b-0 font-strong">
          <span className="@4xl:col-span-2">
            Área
            <span className="type-caption block font-normal text-graphite @xl:hidden">
              {formatEuros(data.area.amountEur)} en {hoursCell(data.area.hours)}
            </span>
            {note ? (
              <span className="type-caption block font-normal text-graphite">{note}</span>
            ) : null}
          </span>
          <span className={cn("num", WIDE)}>{formatEuros(data.area.amountEur)}</span>
          <span className={cn("num", WIDE)}>{hoursCell(data.area.hours)}</span>
          <Rate value={data.area.eurPerHour} />
        </ListRow>
      </List>
    </Section>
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

function ClientGroup(props: {
  data: ProjectsDashboard;
  client: ProjectsDashboard["clients"][number];
  children: ReactNode;
}) {
  const { client: c, data } = props;
  return (
    <>
      <ListGroup>
        <span className="text-pretty @4xl:col-span-2">
          {/* «S. A. U.» no se parte. */}
          {c.name.replace(/\. (?=[A-Z]\.)/g, ".\u00a0")}
          {data.report ? (
            <Link
              to="/reports"
              search={{ client: c.id, period: data.report.period }}
              className="link type-caption ml-3 font-normal whitespace-nowrap text-graphite @max-xl:ml-0 @max-xl:block @max-xl:w-fit"
              aria-label={`${reportLabel(data.report)} de ${c.name}`}
            >
              {reportLabel(data.report)}
            </Link>
          ) : null}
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
  open: boolean;
  onToggle: () => void;
}) {
  const { data, project: p, open } = props;
  const detail = useId();
  const amounts = stripAmounts(props.strip, p.days);
  const note = projectNote(p.notes);
  const provisional = data.status === "open";
  return (
    <>
      <ListRow interactive selected={open} className={cn("items-start", open && "border-b-0")}>
        <span className="flex min-w-0 gap-2">
          <ChevronRight
            aria-hidden
            className={cn("mt-[3px] size-4 flex-none text-graphite", open && "rotate-90")}
          />
          <span className="min-w-0">
            {/* El botón cubre la fila entera: se pulsa en cualquier punto y el foco es uno solo. */}
            <button
              type="button"
              aria-expanded={open}
              aria-controls={detail}
              onClick={props.onToggle}
              className="cursor-pointer text-left font-strong break-words after:absolute after:inset-0"
            >
              {p.name}
            </button>
            <span className="type-caption block text-graphite @xl:hidden">
              {formatEuros(p.amountEur)}
              {Number(p.hours) > 0 ? ` en ${hoursCell(p.hours)}` : ""}
            </span>
            {note ? (
              <span className="handwritten type-caption block text-pretty">{note}</span>
            ) : null}
          </span>
        </span>
        <span className={STRIP}>
          <span
            aria-hidden
            data-chart
            className="grid h-8 items-end gap-px border-b border-rule"
            style={{ gridTemplateColumns: `repeat(${amounts.length}, minmax(0, 1fr))` }}
          >
            {amounts.map((v, i) => (
              <span
                key={props.strip.starts[i]}
                className={cn("rounded-t-[1px]", v > 0 && (provisional ? "hatch-fine" : "bg-ink"))}
                style={{ height: v > 0 ? Math.max(2, (v / props.max) * 30) : 0 }}
              />
            ))}
          </span>
          <span className="sr-only">{stripText(p.days)}</span>
        </span>
        <span className={cn("num", WIDE)}>{formatEuros(p.amountEur)}</span>
        <span className={cn("num", WIDE)}>{hoursCell(p.hours)}</span>
        <Rate value={p.eurPerHour} high={p.high} />
      </ListRow>
      {open ? (
        <li id={detail} className={cn(INSET, "col-span-full border-b border-rule py-4")}>
          <ProjectDetail data={data} project={p} />
        </li>
      ) : null}
    </>
  );
}

/** El proyecto desplegado: por tarea de Redmine, sus issues con más gasto y, a un manager, por persona. */
function ProjectDetail(props: { data: ProjectsDashboard; project: ProjectSpend }) {
  const { project: p } = props;
  const people = p.persons && p.persons.length > 0 ? p.persons : null;
  return (
    <div className="grid gap-x-10 gap-y-5 rounded-md bg-paper p-4 @3xl:grid-cols-2">
      <Block title="Por tarea de Redmine">
        {visibleTasks(p).map((t) => (
          <Line
            key={t.id ?? "none"}
            label={taskLabel(t)}
            sub={
              Number(t.hours) > 0
                ? `${hoursCell(t.hours)}${t.eurPerHour === null ? "" : `, ${formatEuros(t.eurPerHour)} por hora`}`
                : undefined
            }
            red={t.high}
            amount={t.amountEur}
          />
        ))}
      </Block>
      <div className="flex min-w-0 flex-col gap-5">
        <Block title="Issues con más gasto">
          {p.workItems.length === 0 ? (
            <li className="py-2 text-graphite">Se imputa directamente a tareas.</li>
          ) : (
            p.workItems.map((w) => (
              <Line
                key={w.id}
                label={
                  <Link to="/work-items/$id" params={{ id: w.id }} className="link">
                    {w.title}
                  </Link>
                }
                sub={`${issueRef(w)}. ${toolsLine(w)}`}
                amount={w.amountEur}
              />
            ))
          )}
        </Block>
        {people ? (
          <Block title="Por persona">
            {people.map((x) => (
              <Line
                key={x.id}
                label={
                  <Link to="/" search={{ person: x.id }} className="link">
                    {x.name}
                  </Link>
                }
                amount={x.amountEur}
              />
            ))}
          </Block>
        ) : null}
      </div>
    </div>
  );
}

function Block(props: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0">
      <h3 className="border-b border-ink pb-1 font-strong">{props.title}</h3>
      <ul>{props.children}</ul>
    </section>
  );
}

function Line(props: {
  label: ReactNode;
  sub?: string | undefined;
  red?: boolean;
  amount: string;
}) {
  return (
    <li className="flex items-baseline justify-between gap-4 border-b border-rule py-2 last:border-b-0">
      <span className="min-w-0">
        <span className="block break-words">{props.label}</span>
        {props.sub ? (
          <span
            className={cn("type-caption block", props.red ? "text-red-pencil" : "text-graphite")}
          >
            {props.sub}
          </span>
        ) : null}
      </span>
      <span className="num">{formatEuros(props.amount)}</span>
    </li>
  );
}
