import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { Chip, Toolbar } from "../components/filters.tsx";
import { TL } from "../components/issue-trace.tsx";
import { EmptyState, LoadFailed, PageHeader, Sheet, Sheets } from "../components/page.tsx";
import { cn } from "../lib/utils.ts";
import { formatEuros, madridDate } from "../locale.ts";
import {
  type AmountMode,
  amountLine,
  areaLine,
  hoursText,
  issueRef,
  type PeriodFilter,
  type ProjectSpend,
  type ProjectsDashboard,
  periodOptions,
  periodQuery,
  projectNote,
  projectSentence,
  projectsContext,
  projectsLead,
  projectsTitle,
  rateLine,
  reportLabel,
  type Strip,
  selectedProject,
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
  /** Proyecto abierto en la hoja de detalle. */
  readonly project?: string;
}

/**
 * Proyectos (D20, visual-direction § Proyectos): IA por hora de cada proyecto, por cliente, con su
 * gasto diario y sus notas, y el detalle del que se pulsa. «Por persona» y el enlace al informe
 * llegan solo a los managers (D10, D198): la API no los da al resto.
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
  const selected = data ? selectedProject(data, search.project) : null;
  return (
    <>
      <PageHeader
        context={data ? projectsContext(data) : "Proyectos del área"}
        title={data ? projectsTitle(data) : "Proyectos"}
        lead={
          dashboard.error
            ? "No se pudieron cargar los proyectos."
            : ((data && projectsLead(data)) ?? undefined)
        }
      />
      <Toolbar>
        <fieldset aria-label="Periodo" className="flex gap-2">
          {periodOptions(today).map((o) => (
            <Chip
              key={o.id}
              on={filter === o.id}
              onClick={() => navigate({ ...search, period: o.id === "month" ? undefined : o.id })}
            >
              {o.label}
            </Chip>
          ))}
        </fieldset>
        <fieldset aria-label="Cifra" className="flex gap-2">
          <Chip on={mode === "cost"} onClick={() => navigate({ ...search, mode: undefined })}>
            Coste
          </Chip>
          <Chip on={mode === "api"} onClick={() => navigate({ ...search, mode: "api" })}>
            Tarifa API
          </Chip>
        </fieldset>
      </Toolbar>
      <Sheets>
        {dashboard.error ? (
          <Sheet title="Proyectos">
            <LoadFailed what="los proyectos" onRetry={() => void dashboard.refetch()} />
          </Sheet>
        ) : !data ? (
          <Sheet title="Proyectos">
            <p className="text-graphite">Cargando…</p>
          </Sheet>
        ) : (
          <>
            <ProjectsSheet
              data={data}
              selected={selected?.project.id ?? null}
              onSelect={(project) => navigate({ ...search, project })}
            />
            {selected ? (
              <DetailSheet data={data} client={selected.client} project={selected.project} />
            ) : null}
          </>
        )}
      </Sheets>
    </>
  );
}

/** Provisional (mes abierto) a lápiz; definitivo (cerrado) en tinta. */
const figureClass = (d: ProjectsDashboard): string => (d.status === "open" ? "pencil" : "ink");
/** Una IA por hora más de un 30 % sobre la media, en rojo (11 § 6). */
const rateClass = (d: ProjectsDashboard, high: boolean): string =>
  high ? (d.status === "open" ? "pencil-red" : "text-red-pencil") : figureClass(d);

function ProjectsSheet(props: {
  data: ProjectsDashboard;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const { data } = props;
  if (data.clients.length === 0) {
    return (
      <Sheet title="Proyectos">
        <EmptyState
          message="No hay uso de IA imputado a ningún proyecto en este periodo."
          why={
            data.unattributed.events > 0
              ? `Hay ${formatEuros(data.unattributed.amountEur)} sin imputar. Cada persona asigna sus usos en Horas.`
              : "Los usos se imputan a tareas de Redmine por la rama de la issue o desde Horas."
          }
        />
      </Sheet>
    );
  }
  const s = strip(data);
  const max = stripMax(data, s);
  return (
    <Sheet
      title="Proyectos por cliente, de más a menos IA por hora"
      aside={s.weekly ? "Una barra por semana." : null}
    >
      <ul aria-label="Proyectos por cliente" className="flex flex-col">
        <li aria-hidden className={cn(TL, "@max-[760px]:hidden")}>
          <span />
          <StripAxis strip={s} />
          <span />
        </li>
        {data.clients.map((c) => (
          <li key={c.id}>
            <div className="flex flex-wrap items-baseline gap-x-2 border-b border-ink pt-4 pb-2">
              <span className="font-strong">{c.name}</span>
              <span className={cn("type-caption", figureClass(data), "text-graphite")}>
                {formatEuros(c.amountEur)}
              </span>
              {data.report ? (
                <Link
                  to="/reports"
                  search={{ client: c.id, period: data.report.period }}
                  className="type-caption ml-auto underline underline-offset-3"
                  aria-label={`${reportLabel(data.report)} de ${c.name}`}
                >
                  {reportLabel(data.report)}
                </Link>
              ) : null}
            </div>
            <ul aria-label={c.name}>
              {c.projects.map((p) => (
                <ProjectRow
                  key={p.id}
                  data={data}
                  project={p}
                  strip={s}
                  max={max}
                  on={p.id === props.selected}
                  onSelect={() => props.onSelect(p.id)}
                />
              ))}
            </ul>
          </li>
        ))}
        {data.unattributed.events > 0 ? (
          <SummaryRow
            label="Sin imputar"
            amount={formatEuros(data.unattributed.amountEur)}
            note="Usos sin tarea de Redmine. Cada persona los asigna en Horas."
            data={data}
          />
        ) : null}
        <SummaryRow
          label="Área"
          amount={areaLine(data)}
          rate={rateLine(data.area.eurPerHour)}
          note="IA por hora: el gasto en IA entre las horas de Redmine."
          data={data}
        />
      </ul>
    </Sheet>
  );
}

function ProjectRow(props: {
  data: ProjectsDashboard;
  project: ProjectSpend;
  strip: Strip;
  max: number;
  on: boolean;
  onSelect: () => void;
}) {
  const { data, project: p } = props;
  const amounts = stripAmounts(props.strip, p.days);
  return (
    <li
      className={cn(
        TL,
        "relative border-b border-rule",
        props.on ? "bg-highlighter-soft" : "hover:bg-[var(--hover-veil)]",
      )}
    >
      <span className="flex min-w-0 flex-col items-start px-2 py-3">
        {/* El botón cubre la fila entera: se pulsa en cualquier punto y el foco es uno solo. */}
        <button
          type="button"
          aria-pressed={props.on}
          onClick={props.onSelect}
          className="cursor-pointer text-left after:absolute after:inset-0"
        >
          {p.name}
        </button>
        <span className={cn("type-caption", figureClass(data))}>{amountLine(p)}</span>
        <span
          className={cn(
            "type-title num text-left",
            p.eurPerHour === null
              ? "type-caption font-normal text-graphite"
              : rateClass(data, p.high),
          )}
        >
          {rateLine(p.eurPerHour)}
        </span>
      </span>
      <span className="flex items-end py-3 @max-[760px]:px-2 @max-[760px]:pt-0">
        <span
          aria-hidden
          className="grid h-12 w-full items-end gap-0.5"
          style={{ gridTemplateColumns: `repeat(${amounts.length}, minmax(0, 1fr))` }}
        >
          {amounts.map((v, i) => (
            <span
              key={props.strip.starts[i]}
              className={cn(
                "block rounded-t-[2px]",
                data.status === "open" ? "bg-graphite" : "bg-ink",
              )}
              style={{ height: v > 0 ? Math.max(2, Math.round((v / props.max) * 44)) : 0 }}
            />
          ))}
        </span>
        <span className="sr-only">{stripText(p.days)}</span>
      </span>
      <span className="pencil type-caption px-2 py-3 pl-4 @max-[760px]:pt-0 @max-[760px]:pl-2">
        {projectNote(p.notes)}
      </span>
    </li>
  );
}

function StripAxis(props: { strip: Strip }) {
  const n = props.strip.starts.length;
  return (
    <span className="relative h-5">
      {props.strip.labels.map((l) => (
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
  );
}

/** Pie de la hoja: «Sin imputar» y el total del área con la definición de la métrica. */
function SummaryRow(props: {
  data: ProjectsDashboard;
  label: string;
  amount: string;
  rate?: string;
  note: string;
}) {
  const figure = figureClass(props.data);
  return (
    <li className={cn(TL, "border-b border-rule last:border-b-0")}>
      <span className="flex flex-col px-2 py-3">
        <span className="font-strong">{props.label}</span>
        <span className={cn("type-caption", figure)}>{props.amount}</span>
      </span>
      <span
        className={cn(
          "type-title num self-center text-left @max-[760px]:px-2 @max-[760px]:pb-3",
          figure,
        )}
      >
        {props.rate}
      </span>
      <span className="type-caption px-2 py-3 pl-4 text-graphite @max-[760px]:pt-0 @max-[760px]:pl-2">
        {props.note}
      </span>
    </li>
  );
}

/** El proyecto pulsado: por tarea de Redmine, sus issues con más gasto y, a un manager, por persona. */
function DetailSheet(props: { data: ProjectsDashboard; client: string; project: ProjectSpend }) {
  const { data, project: p } = props;
  const figure = cn("num", figureClass(data));
  const top = Math.max(0, ...p.workItems.map((w) => Number(w.amountEur)));
  const tasks = visibleTasks(p);
  return (
    <Sheet title={p.name} aside={props.client}>
      <p className="max-w-[700px]">{projectSentence(p, data)}</p>
      <div className="mt-8 grid grid-cols-2 gap-x-12 gap-y-8 @max-[760px]:grid-cols-1">
        <Block title="Por tarea de Redmine">
          <table className="w-full border-collapse text-left [&_tbody_tr:last-child>td]:border-b-0 [&_td]:border-b [&_td]:border-rule [&_td]:py-2 [&_td+td]:pl-4 [&_th]:border-b [&_th]:border-ink [&_th]:pb-2 [&_th]:font-normal [&_th+th]:pl-4">
            <thead className="type-caption text-graphite">
              <tr>
                <th scope="col">Tarea</th>
                <th scope="col" className="num">
                  {data.mode === "api" ? "Tarifa API" : "Gasto IA"}
                </th>
                <th scope="col" className="num">
                  Horas
                </th>
                <th scope="col" className="num @max-[760px]:hidden">
                  Por hora
                </th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((t) => (
                <tr key={t.id ?? "none"}>
                  <td>{taskLabel(t)}</td>
                  <td className={figure}>{formatEuros(t.amountEur)}</td>
                  <td className={figure}>{hoursText(t.hours)}&nbsp;h</td>
                  <td className={cn("num @max-[760px]:hidden", rateClass(data, t.high))}>
                    {t.eurPerHour === null ? "—" : formatEuros(t.eurPerHour)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Block>
        <Block title="Issues con más gasto">
          {p.workItems.length === 0 ? (
            <p className="text-graphite">
              Sin issues: es trabajo imputado directamente a tareas de Redmine.
            </p>
          ) : (
            <ul>
              {p.workItems.map((w) => (
                <li key={w.id} className="border-b border-rule py-2 last:border-b-0">
                  <span className="flex items-baseline justify-between gap-4">
                    <Link
                      to="/work-items/$id"
                      params={{ id: w.id }}
                      className="min-w-0 no-underline hover:underline"
                    >
                      <span className="mono type-caption text-graphite">{issueRef(w)}</span>{" "}
                      {w.title}
                    </Link>
                    <span className={figure}>{formatEuros(w.amountEur)}</span>
                  </span>
                  <span aria-hidden className="my-2 flex h-2 rounded-[2px] bg-rule">
                    <span
                      className={cn(
                        "rounded-[2px]",
                        data.status === "open" ? "bg-graphite" : "bg-ink",
                      )}
                      style={{ width: `${top > 0 ? (Number(w.amountEur) / top) * 100 : 0}%` }}
                    />
                  </span>
                  <span className="type-caption text-graphite">{toolsLine(w)}</span>
                </li>
              ))}
            </ul>
          )}
        </Block>
        {p.persons && p.persons.length > 0 ? (
          <Block title="Por persona">
            <ul>
              {p.persons.map((x) => (
                <li
                  key={x.id}
                  className="flex justify-between gap-4 border-b border-rule py-2 last:border-b-0"
                >
                  <Link to="/" search={{ person: x.id }} className="no-underline hover:underline">
                    {x.name}
                  </Link>
                  <span className={figure}>{formatEuros(x.amountEur)}</span>
                </li>
              ))}
            </ul>
          </Block>
        ) : null}
      </div>
    </Sheet>
  );
}

function Block(props: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0">
      <h3 className="mb-3 font-strong">{props.title}</h3>
      {props.children}
    </section>
  );
}
