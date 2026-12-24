import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { unwrap } from "../api/client.ts";
import { reading } from "../api/reading.ts";
import { useApp } from "../app-context.tsx";
import { FilterBar, SortMenu } from "../components/filters.tsx";
import { axis, bars } from "../components/issue-trace.ts";
import {
  ISSUE_NUMBERS,
  TraceGroup,
  TraceLegend,
  TraceList,
  TraceRow,
} from "../components/issue-trace.tsx";
import { Empty, LoadFailed, Loading, PageHeader, Section } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { Segmented } from "../components/ui/segmented.tsx";
import { formatEuros } from "../locale.ts";
import { issueMeta } from "./home-issues.ts";
import {
  cost,
  type IssueSort,
  issueGroups,
  issuesContext,
  issuesTitle,
  type Scope,
  SORTS,
  traceItem,
  typeLabel,
  type WorkItemsList,
} from "./issues-model.ts";
import { noteText, personLabel } from "./work-unit-text.ts";

/** Filtros de Issues en la URL (router.tsx): `scope`, `type` («» = Sin tipo) y `project`. */
interface IssuesSearch {
  readonly scope?: "team";
  readonly type?: string;
  readonly project?: string;
  readonly sort?: Exclude<IssueSort, "recent">;
}

/**
 * Issues (D91, visual-direction § Issues): las issues en curso y las entregadas del mes, con la
 * misma fila que Tu trabajo. En «Todo el equipo», quien no es manager ve «Otra persona» en lugar del
 * nombre (D92): la API ya no se lo da.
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
  const { data, failed } = reading(list);
  const clear = () => navigate({ scope: search.scope, sort: search.sort });
  return (
    <>
      <PageHeader
        title={data ? issuesTitle(data) : failed ? "No se pudieron leer las issues" : null}
        lead={data ? `En ${issuesContext(data).toLowerCase()}` : null}
      />
      <FilterBar
        onClear={clear}
        sort={
          <SortMenu
            value={search.sort ?? "recent"}
            options={SORTS}
            onChange={(id) => navigate({ ...search, sort: id === "recent" ? undefined : id })}
          />
        }
        facets={[
          {
            label: "Tipo",
            all: "Todos los tipos",
            value: search.type,
            options: (data?.facets.types ?? []).map((t) => ({
              value: t ?? "",
              label: typeLabel(t),
            })),
            missing: typeLabel(search.type || null),
            onChange: (type) => navigate({ ...search, type }),
          },
          {
            label: "Proyecto",
            all: "Todos los proyectos",
            value: search.project,
            options: (data?.facets.projects ?? []).map((p) => ({ value: p.id, label: p.name })),
            missing: "Proyecto sin issues",
            onChange: (project) => navigate({ ...search, project }),
          },
        ]}
      >
        <Segmented
          label="De quién"
          value={scope}
          options={[
            { id: "mine", label: "Mías" },
            { id: "team", label: "Todo el equipo" },
          ]}
          onChange={(id) => navigate({ ...search, scope: id === "team" ? id : undefined })}
        />
      </FilterBar>
      {failed ? (
        <Section title="Issues">
          <LoadFailed what="las issues" onRetry={() => void list.refetch()} />
        </Section>
      ) : data ? (
        <IssuesSection
          data={data}
          scope={scope}
          sort={search.sort ?? "recent"}
          onClear={search.type !== undefined || search.project !== undefined ? clear : undefined}
        />
      ) : (
        <Section title="Issues">
          <Loading />
        </Section>
      )}
    </>
  );
}

function IssuesSection(props: {
  data: WorkItemsList;
  scope: Scope;
  sort: IssueSort;
  onClear: (() => void) | undefined;
}) {
  const { data, scope } = props;
  if (data.items.length === 0) {
    return (
      <Section title="Issues">
        {props.onClear ? (
          <Empty
            message="Ninguna issue cumple los filtros."
            action={<Button onClick={props.onClear}>Limpiar los filtros</Button>}
          />
        ) : (
          <Empty
            message={
              scope === "team"
                ? "Nadie ha usado IA en una issue este mes."
                : "Este mes no has usado IA en ninguna issue."
            }
            why="Salen aquí al usar IA en su rama."
            action={
              scope === "mine" ? (
                <Button asChild>
                  <Link to="/work-items" search={{ scope: "team" }}>
                    Ver las del equipo
                  </Link>
                </Button>
              ) : undefined
            }
          />
        )}
      </Section>
    );
  }
  const ax = axis(data.calendar.from, data.calendar.to, data.today);
  const items = data.items.map(traceItem);
  const barsOf = bars(items, ax.days);
  const byId = new Map(items.map((i) => [i.id, i]));
  return (
    <Section
      flush
      title="Issues"
      aside={
        <TraceLegend
          high={data.items.some((i) => i.trace.some((s) => s.highContext))}
          normal={data.items.some((i) => i.normal.durationDays.median)}
        />
      }
    >
      <TraceList label="Issues" axis={ax} who={scope === "team"} numbers={ISSUE_NUMBERS} times>
        {issueGroups(data, scope, props.sort).map((g) => (
          <TraceGroup key={g.label} label={g.label} sum={g.sum} times>
            {g.items.map((row) => (
              <TraceRow
                key={row.id}
                item={byId.get(row.id) ?? traceItem(row)}
                title={row.title}
                meta={issueMeta(row)}
                {...(scope === "team" ? { who: personLabel(row.persons) } : {})}
                cost={formatEuros(cost(row, scope))}
                costNote={
                  scope === "mine" && row.myCostEur !== null && row.myCostEur !== row.costEur
                    ? `de ${formatEuros(row.costEur)}`
                    : null
                }
                note={row.note ? noteText(row.note) : null}
                bars={barsOf.get(row.id) ?? []}
                axis={ax}
              />
            ))}
          </TraceGroup>
        ))}
      </TraceList>
    </Section>
  );
}
