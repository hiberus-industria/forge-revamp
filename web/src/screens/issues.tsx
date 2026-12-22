import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { axis, bars } from "../components/issue-trace.ts";
import { TraceGroup, TraceLegend, TraceList, TraceRow } from "../components/issue-trace.tsx";
import { EmptyState, LoadFailed, PageHeader, Sheet, Sheets } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { cn } from "../lib/utils.ts";
import { formatEuros, formatMonth, madridDate } from "../locale.ts";
import { issuesTitle as sheetTitle } from "./home-issues.ts";
import {
  cost,
  issueGroups,
  issuesContext,
  issuesLead,
  issuesTitle,
  rowMeta,
  type Scope,
  traceItem,
  typeLabel,
  type WorkItemsList,
} from "./issues-model.ts";
import { costTimes, noteFact } from "./work-unit-text.ts";

/** Filtros de Issues en la URL (router.tsx): `scope`, `type` («» = Sin tipo) y `project`. */
interface IssuesSearch {
  readonly scope?: "team";
  readonly type?: string;
  readonly project?: string;
}

/**
 * Issues (D91, visual-direction § Issues): las issues en curso y las entregadas del mes, con la
 * misma fila y el mismo trazo que Tu trabajo; de cada nota, solo el hecho. En «Todo el equipo», quien
 * no es manager ve «Otra persona» en lugar del nombre (D92): la API ya no se lo da.
 */
export function IssuesScreen() {
  const { api } = useApp();
  const search = useSearch({ strict: false }) as IssuesSearch;
  const go = useNavigate();
  const navigate = (next: { [K in keyof IssuesSearch]?: IssuesSearch[K] | undefined }) =>
    void go({
      to: "/work-items",
      search: Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)),
    });
  const scope: Scope = search.scope ?? "mine";
  const list = useQuery({
    queryKey: ["dashboards", "work-items", scope, search.type ?? null, search.project ?? null],
    queryFn: async () =>
      unwrap(
        await api.GET("/v1/dashboards/work-items", {
          params: {
            query: {
              scope,
              ...(search.type !== undefined ? { type: search.type } : {}),
              ...(search.project ? { projectId: search.project } : {}),
            },
          },
        }),
      ),
    placeholderData: (previous) => previous,
  });
  const data = list.data;
  const filtered = search.type !== undefined || search.project !== undefined;
  return (
    <>
      <PageHeader
        context={data ? issuesContext(data) : formatMonth(madridDate(new Date()))}
        title={data ? issuesTitle(data, scope) : "Issues"}
        lead={
          list.error
            ? "No se pudieron cargar las issues."
            : ((data && issuesLead(data.items)) ?? undefined)
        }
      />
      <Toolbar>
        <fieldset aria-label="De quién" className="flex gap-2">
          <Chip on={scope === "mine"} onClick={() => navigate({ ...search, scope: undefined })}>
            Mías
          </Chip>
          <Chip on={scope === "team"} onClick={() => navigate({ ...search, scope: "team" })}>
            Todo el equipo
          </Chip>
        </fieldset>
        <Select
          label="Tipo"
          value={search.type === undefined ? "*" : `t:${search.type}`}
          onChange={(v) => navigate({ ...search, type: v === "*" ? undefined : v.slice(2) })}
          options={[
            { value: "*", label: "Todos los tipos" },
            ...(data?.facets.types ?? []).map((t) => ({
              value: `t:${t ?? ""}`,
              label: typeLabel(t),
            })),
            ...(search.type !== undefined &&
            !(data?.facets.types ?? []).includes(search.type === "" ? null : search.type)
              ? [{ value: `t:${search.type}`, label: typeLabel(search.type || null) }]
              : []),
          ]}
        />
        <Select
          label="Proyecto"
          value={search.project ?? "*"}
          onChange={(v) => navigate({ ...search, project: v === "*" ? undefined : v })}
          options={[
            { value: "*", label: "Todos los proyectos" },
            ...(data?.facets.projects ?? []).map((p) => ({ value: p.id, label: p.name })),
          ]}
        />
      </Toolbar>
      <Sheets>
        {list.error ? (
          <Sheet title="Issues">
            <LoadFailed what="las issues" onRetry={() => void list.refetch()} />
          </Sheet>
        ) : data ? (
          <IssuesSheet data={data} scope={scope} filtered={filtered} />
        ) : (
          <Sheet title="Issues">
            <p className="text-graphite">Cargando…</p>
          </Sheet>
        )}
      </Sheets>
    </>
  );
}

function IssuesSheet(props: { data: WorkItemsList; scope: Scope; filtered: boolean }) {
  const { data, scope } = props;
  const title = sheetTitle(data.calendar.from, data.calendar.to, data.today, "Issues");
  if (data.items.length === 0) {
    return (
      <Sheet title={title}>
        {props.filtered ? (
          <EmptyState
            message="Ninguna issue del periodo cumple los filtros."
            why="Prueba con otro tipo u otro proyecto."
            action={
              <Button asChild>
                <Link to="/work-items" search={scope === "team" ? { scope: "team" } : {}}>
                  Quitar los filtros
                </Link>
              </Button>
            }
          />
        ) : (
          <EmptyState
            message={
              scope === "team"
                ? "Nadie del equipo ha usado IA en una issue este mes."
                : "Este mes no has usado IA en ninguna issue."
            }
            why="Forge las enlaza por la rama: cuando se use IA en la rama de una issue, aparecerá aquí."
          />
        )}
      </Sheet>
    );
  }
  const ax = axis(data.calendar.from, data.calendar.to, data.today);
  const items = data.items.map(traceItem);
  const barsOf = bars(items, ax.days);
  const byId = new Map(items.map((i) => [i.id, i]));
  return (
    <Sheet title={title} aside={<TraceLegend />}>
      <TraceList label="Issues" axis={ax}>
        {issueGroups(data, scope).map((g) => (
          <TraceGroup key={g.label} label={g.label} sum={g.sum}>
            {g.items.map((row) => {
              const item = byId.get(row.id) ?? traceItem(row);
              return (
                <TraceRow
                  key={row.id}
                  item={item}
                  title={row.title}
                  meta={rowMeta(row, scope)}
                  cost={formatEuros(cost(row, scope))}
                  times={costTimes(row)}
                  costNote={
                    scope === "mine" && row.myCostEur !== null && row.myCostEur !== row.costEur
                      ? `de ${formatEuros(row.costEur)} en total`
                      : null
                  }
                  note={row.note ? noteFact(row.note) : null}
                  bars={barsOf.get(row.id) ?? []}
                  axis={ax}
                />
              );
            })}
          </TraceGroup>
        ))}
      </TraceList>
    </Sheet>
  );
}

/** Barra de filtros (DESIGN.md › Layout): sobre el papel, entre la cabecera y la primera hoja. */
function Toolbar(props: { children: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-center gap-3 @max-[760px]:[&>select]:flex-1">
      {props.children}
    </div>
  );
}

function Chip(props: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={props.on}
      onClick={props.onClick}
      className={cn(
        "h-10 cursor-pointer rounded-md px-4",
        props.on
          ? "font-strong bg-highlighter text-ink"
          : "shadow-[inset_0_0_0_1px_var(--rule)] hover:bg-[var(--hover-veil)]",
      )}
    >
      {props.children}
    </button>
  );
}

function Select(props: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <select
      aria-label={props.label}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
      className="h-10 min-w-0 rounded-md bg-transparent px-3 shadow-[inset_0_0_0_1px_var(--rule)]"
    >
      {props.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
