import { Link, useParams } from "@tanstack/react-router";
import { FileText } from "lucide-react";
import { reading } from "../api/reading.ts";
import { AxisLabels } from "../components/issue-trace.tsx";
import { List, ListHead, ListRow } from "../components/list.tsx";
import {
  Columns,
  Empty,
  Figures,
  LoadFailed,
  Loading,
  PageHeader,
  Section,
} from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { Term } from "../components/ui/tooltip.tsx";
import { cn } from "../lib/utils.ts";
import { formatEuros } from "../locale.ts";
import { ProjectsFilters, useProjects } from "./projects-filters.tsx";
import {
  averageText,
  findProject,
  hoursCell,
  issueRef,
  type ProjectSpend,
  type ProjectsDashboard,
  partOf,
  projectNote,
  projectsContext,
  rateCell,
  reportLabel,
  strip,
  stripAmounts,
  stripText,
  taskLabel,
  toolsLine,
  visibleTasks,
} from "./projects-model.ts";

/**
 * Ficha de un proyecto (visual-direction § Proyectos): en qué se fue su gasto de IA en el periodo.
 * «Por persona» y el enlace al informe llegan solo a los managers (D10, D198): la API no los da al
 * resto.
 */
export function ProjectScreen() {
  const { id } = useParams({ strict: false }) as { id: string };
  const { dashboard } = useProjects();
  const { data, failed } = reading(dashboard);
  const found = data ? findProject(data, id) : null;
  if (!data || !found) {
    return (
      <>
        <PageHeader
          title={
            failed ? "Proyecto" : data ? "Este proyecto no tiene uso de IA en el periodo" : null
          }
        />
        <ProjectsFilters />
        <Section title="Proyecto">
          {failed ? (
            <LoadFailed what="los datos del proyecto" onRetry={() => void dashboard.refetch()} />
          ) : !data ? (
            <Loading />
          ) : (
            <Empty
              message="Prueba con otro periodo."
              action={
                <Button asChild>
                  <Link to="/projects">Ver los proyectos</Link>
                </Button>
              }
            />
          )}
        </Section>
      </>
    );
  }
  const { client, project } = found;
  return (
    <>
      <PageHeader
        crumb={client.name}
        context={projectsContext(data)}
        title={project.name}
        lead={projectNote(project.notes)}
        actions={
          data.report ? (
            <Button asChild>
              <Link
                to="/reports"
                search={{ client: client.id, period: data.report.period }}
                aria-label={`${reportLabel(data.report)} de ${client.name}`}
              >
                <FileText aria-hidden />
                <span className="max-md:sr-only">{reportLabel(data.report)}</span>
              </Link>
            </Button>
          ) : null
        }
      />
      <ProjectsFilters />
      <Columns
        aside={
          <>
            <RateSection data={data} project={project} />
            <PersonsSection project={project} />
          </>
        }
      >
        {data.withDays ? <SpendSection data={data} project={project} /> : null}
        <TasksSection project={project} />
        <IssuesSection project={project} />
      </Columns>
    </>
  );
}

interface Props {
  readonly data: ProjectsDashboard;
  readonly project: ProjectSpend;
}

function RateSection({ data, project: p }: Props) {
  const average = averageText(data, p);
  return (
    <Section title="IA por hora">
      <p className={cn("type-figure tabular-nums", p.high && "text-red-pencil")}>
        {rateCell(p.eurPerHour)}
      </p>
      {average ? <p className="type-caption text-graphite">{average}</p> : null}
      <Figures
        rows={[
          {
            key: "amount",
            name: data.mode === "api" ? "Tarifa API" : "Gasto",
            value: formatEuros(p.amountEur),
          },
          { key: "hours", name: "Horas en Redmine", value: hoursCell(p.hours) },
          {
            key: "part",
            name: "Del gasto del área",
            value: partOf(p.amountEur, data.area.amountEur),
          },
        ]}
      />
    </Section>
  );
}

const CHART = 112;

function SpendSection({ data, project: p }: Props) {
  const s = strip(data);
  const amounts = stripAmounts(s, p.days);
  const max = Math.max(...amounts, 0);
  return (
    <Section title={s.weekly ? "Semana a semana" : "Día a día"}>
      <div
        aria-hidden
        data-chart
        className="grid items-end gap-1 border-b-2 border-ink"
        style={{
          gridTemplateColumns: `repeat(${amounts.length}, minmax(0, 1fr))`,
          height: CHART,
        }}
      >
        {amounts.map((v, i) => (
          <span
            key={s.starts[i]}
            title={v > 0 ? formatEuros(String(v)) : undefined}
            className={cn(
              "mx-auto w-full max-w-8 rounded-t-[2px]",
              v > 0 && (data.status === "open" ? "hatch-fine" : "bg-ink"),
            )}
            style={{ height: v > 0 ? Math.max(3, (v / max) * (CHART - 4)) : 0 }}
          />
        ))}
      </div>
      <div className="mt-1.5">
        <AxisLabels labels={s.labels} days={s.starts.length} />
      </div>
      <p className="sr-only">{stripText(p.days)}</p>
    </Section>
  );
}

const WIDE = "@max-xl:hidden";

function TasksSection(props: { project: ProjectSpend }) {
  const { project: p } = props;
  const tasks = visibleTasks(p);
  if (tasks.length === 0) return null;
  return (
    <Section flush title="Por tarea de Redmine">
      <List
        label="Por tarea de Redmine"
        columns="minmax(0, 1fr) max-content max-content max-content max-content"
        mobile="minmax(0, 1fr) max-content"
      >
        <ListHead>
          <span>Tarea</span>
          <span className="num">Parte</span>
          <span className="num">Horas</span>
          <span className="num">Gasto</span>
          <span className="num">
            <Term hint="El gasto en IA entre las horas de Redmine. En rojo, más de un 30 % sobre la media del área.">
              IA por hora
            </Term>
          </span>
        </ListHead>
        {tasks.map((t) => (
          <ListRow key={t.id ?? "none"} className="items-center">
            <span className="min-w-0">
              <span className="block truncate" title={taskLabel(t)}>
                {taskLabel(t)}
              </span>
              <span className="type-caption block text-graphite @xl:hidden">
                {hoursCell(t.hours)}, {rateCell(t.eurPerHour)}
                {t.eurPerHour === null ? "" : "/h"}
              </span>
            </span>
            <span className={cn("num text-graphite", WIDE)}>
              {partOf(t.amountEur, p.amountEur)}
            </span>
            <span className={cn("num", WIDE)}>{hoursCell(t.hours)}</span>
            <span className="num">{formatEuros(t.amountEur)}</span>
            <span className={cn("num font-strong", WIDE, t.high && "text-red-pencil")}>
              {rateCell(t.eurPerHour)}
            </span>
          </ListRow>
        ))}
      </List>
    </Section>
  );
}

function IssuesSection(props: { project: ProjectSpend }) {
  const { workItems } = props.project;
  if (workItems.length === 0) return null;
  return (
    <Section flush title="Issues con más gasto">
      <List
        label="Issues con más gasto"
        columns="minmax(0, 1fr) minmax(0, 0.8fr) max-content"
        mobile="minmax(0, 1fr) max-content"
      >
        <ListHead>
          <span>Issue</span>
          <span>Herramientas</span>
          <span className="num">Gasto</span>
        </ListHead>
        {workItems.map((w) => (
          <ListRow key={w.id} interactive className="items-center">
            <span className="min-w-0">
              <Link
                to="/work-items/$id"
                params={{ id: w.id }}
                title={w.title}
                className="block truncate no-underline group-hover:underline group-hover:underline-offset-3 after:absolute after:inset-0"
              >
                {w.title}
              </Link>
              <span className="type-caption block truncate text-graphite">{issueRef(w)}</span>
            </span>
            <span className={cn("truncate text-graphite", WIDE)} title={toolsLine(w)}>
              {toolsLine(w)}
            </span>
            <span className="num">{formatEuros(w.amountEur)}</span>
          </ListRow>
        ))}
      </List>
    </Section>
  );
}

function PersonsSection(props: { project: ProjectSpend }) {
  const { persons } = props.project;
  if (!persons || persons.length === 0) return null;
  const max = Math.max(...persons.map((x) => Number(x.amountEur)));
  return (
    <Section title="Por persona">
      <ul className="flex flex-col gap-3">
        {persons.map((x) => (
          <li key={x.id}>
            <span className="flex items-baseline justify-between gap-4">
              <Link to="/" search={{ person: x.id }} className="link min-w-0 truncate">
                {x.name}
              </Link>
              <span className="num">{formatEuros(x.amountEur)}</span>
            </span>
            <span aria-hidden className="mt-1 block h-1.5 rounded-[2px] bg-track">
              <span
                className="block h-full rounded-[2px] bg-ink"
                style={{ width: `${max > 0 ? (Number(x.amountEur) / max) * 100 : 0}%` }}
              />
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}
