import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { reading } from "../api/reading.ts";
import { AxisLabels } from "../components/issue-trace.tsx";
import { List, ListGroup, ListHead, ListRow } from "../components/list.tsx";
import { Empty, LoadFailed, Loading, PageHeader, Section } from "../components/page.tsx";
import { Term } from "../components/ui/tooltip.tsx";
import { cn } from "../lib/utils.ts";
import { formatEuros } from "../locale.ts";
import { ProjectsFilters, type ProjectsSearch, useProjects } from "./projects-filters.tsx";
import {
  areaNote,
  averageCell,
  hoursCell,
  type ProjectSpend,
  type ProjectsDashboard,
  projectsContext,
  projectsLead,
  projectsTitle,
  rateCell,
  type Strip,
  strip,
  stripAmounts,
  stripMax,
  stripText,
} from "./projects-model.ts";

/**
 * Proyectos (D20, visual-direction § Proyectos): el libro mayor del área. Cada proyecto con su gasto
 * por día, gasto, horas e IA por hora; la fila abre su ficha.
 */
export function ProjectsScreen() {
  const { search, dashboard } = useProjects();
  const { data, failed } = reading(dashboard);
  return (
    <>
      <PageHeader
        context={data ? projectsContext(data) : null}
        title={data ? projectsTitle(data) : failed ? "Proyectos" : null}
        lead={data ? projectsLead(data) : null}
      />
      <ProjectsFilters />
      {failed ? (
        <Section title="Por cliente">
          <LoadFailed what="los proyectos" onRetry={() => void dashboard.refetch()} />
        </Section>
      ) : !data ? (
        <Section title="Por cliente">
          <Loading />
        </Section>
      ) : (
        <ProjectsSection data={data} search={search} />
      )}
    </>
  );
}

/** Las columnas que en móvil van en la línea de debajo del nombre. */
const WIDE = "@max-xl:hidden";
/** La tira de días y la comparación solo caben en la página ancha. */
const WIDER = "@max-4xl:hidden";

function ProjectsSection(props: { data: ProjectsDashboard; search: ProjectsSearch }) {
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
  // Sin gasto por día (D214) no hay tira: la columna entera se quita.
  const s = data.withDays ? strip(data) : null;
  const max = s ? stripMax(data, s) : 0;
  return (
    <Section flush title="Por cliente" aside="De más a menos IA por hora">
      <List
        label="Proyectos por cliente"
        columns={`minmax(0, 1fr) ${s ? "minmax(130px, 20%) " : ""}max-content max-content max-content max-content`}
        medium="minmax(0, 1fr) max-content max-content max-content"
        mobile="minmax(0, 1fr) max-content"
      >
        <ListHead>
          <span>Proyecto</span>
          {s ? (
            <span className={WIDER}>
              <AxisLabels labels={s.labels} days={s.starts.length} />
            </span>
          ) : null}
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
          <ClientGroup key={c.id} client={c} withDays={data.withDays}>
            {c.projects.map((p) => (
              <ProjectRow
                key={p.id}
                data={data}
                project={p}
                strip={s}
                max={max}
                search={props.search}
              />
            ))}
          </ClientGroup>
        ))}
        <Totals data={data} />
      </List>
    </Section>
  );
}

/** El nombre de una fila que resume otras ocupa también la columna de la tira, si la hay. */
const nameSpan = (withDays: boolean) => (withDays ? "@4xl:col-span-2" : undefined);

/** Al pie: lo que no tiene proyecto y el área entera. */
function Totals(props: { data: ProjectsDashboard }) {
  const { area, unattributed, withDays } = props.data;
  const note = areaNote(props.data);
  return (
    <>
      <ListGroup>
        <span className={nameSpan(withDays)}>Área</span>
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
          <span className={nameSpan(withDays)}>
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

function ClientGroup(props: { client: Client; withDays: boolean; children: ReactNode }) {
  const { client: c } = props;
  return (
    <>
      <ListGroup>
        <span className={cn("truncate", nameSpan(props.withDays))} title={c.name}>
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
  strip: Strip | null;
  max: number;
  search: ProjectsSearch;
}) {
  const { data, project: p } = props;
  return (
    <ListRow interactive className="items-center">
      <span className="min-w-0">
        <Link
          to="/projects/$id"
          params={{ id: p.id }}
          search={props.search}
          title={p.name}
          className="block truncate no-underline group-hover:underline group-hover:underline-offset-3 after:absolute after:inset-0"
        >
          {p.name}
        </Link>
        <span className="type-caption block text-graphite @xl:hidden">
          {formatEuros(p.amountEur)}
          {Number(p.hours) > 0 ? ` en ${hoursCell(p.hours)}` : ""}
        </span>
      </span>
      {props.strip ? (
        <DayStrip
          strip={props.strip}
          days={p.days}
          max={props.max}
          provisional={data.status === "open"}
        />
      ) : null}
      <span className={cn("num", WIDE)}>{formatEuros(p.amountEur)}</span>
      <span className={cn("num", WIDE)}>{hoursCell(p.hours)}</span>
      <Rate value={p.eurPerHour} high={p.high} />
      <span className={cn("num text-graphite", p.high && "text-red-pencil", WIDER)}>
        {averageCell(p.overAverage)}
      </span>
    </ListRow>
  );
}

/** La tira del gasto de un proyecto, a la escala de todos. */
function DayStrip(props: {
  strip: Strip;
  days: ProjectSpend["days"];
  max: number;
  provisional: boolean;
}) {
  const amounts = stripAmounts(props.strip, props.days);
  return (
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
            className={cn(
              "rounded-t-[1px]",
              v > 0 && (props.provisional ? "hatch-fine" : "bg-ink"),
            )}
            style={{ height: v > 0 ? Math.max(2, (v / props.max) * 26) : 0 }}
          />
        ))}
      </span>
      <span className="sr-only">{stripText(props.days)}</span>
    </span>
  );
}
