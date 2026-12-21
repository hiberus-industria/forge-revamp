import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Fragment } from "react";
import { ApiError, unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { EmptyState, LoadFailed, PageHeader, Sheet } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { cn } from "../lib/utils.ts";
import { formatEuros, parseIsoDay } from "../locale.ts";
import { useClients } from "./catalog-queries.ts";
import { lastClosed, todayIso } from "./period-close-model.ts";
import {
  type ClientReport,
  excelFileName,
  fetchReport,
  figuresLine,
  fileNameFrom,
  formatPerHour,
  formatReportHours,
  issuedLine,
  LEVELS,
  monthOption,
  periodLabel,
  projectModels,
  pullRequestsLine,
  type ReportLevel,
  type ReportProject,
  reportHeadline,
  reportSummary,
  signedEuros,
  taskName,
  unpricedLine,
  workItemRef,
} from "./report-model.ts";

export interface ReportsSearch {
  client?: string;
  period?: string;
  level?: ReportLevel;
}

const CONTEXT = (
  <>
    <Link to="/period-close" className="underline underline-offset-3">
      Cierre de mes
    </Link>{" "}
    › Informe de cliente
  </>
);

/**
 * Informe de cliente (D49, D69, visual-direction § Informe de cliente): la vista previa del documento
 * tal y como se imprime, siempre en claro. «Descargar PDF» abre el diálogo de impresión, que deja
 * solo la hoja; «Excel» lo descarga. Mes abierto = borrador. Sin nombres de personas.
 */
export function ReportsScreen() {
  const { api } = useApp();
  const search = useSearch({ strict: false }) as ReportsSearch;
  const navigate = useNavigate();
  const today = todayIso();
  const clients = useClients();
  const periods = useQuery({
    queryKey: ["periods"],
    queryFn: async () => unwrap(await api.GET("/v1/periods")).items,
  });
  const active = (clients.data ?? [])
    .filter((c) => !c.archived || c.id === search.client)
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
  const clientId = search.client ?? active[0]?.id;
  const period =
    search.period ??
    (periods.data ? (lastClosed(periods.data) ?? periods.data[0]?.period) : undefined);
  const level = search.level ?? "tasks";
  const setSearch = (next: ReportsSearch) =>
    void navigate({
      to: "/reports",
      search: {
        ...(clientId ? { client: clientId } : {}),
        ...(period ? { period } : {}),
        level,
        ...next,
      },
    });

  const report = useQuery({
    queryKey: ["reports", clientId, period],
    queryFn: () => fetchReport(api, clientId ?? "", period ?? ""),
    enabled: !!clientId && !!period,
  });

  const excel = useMutation({
    mutationFn: async (r: ClientReport) => {
      const result = await api.GET("/v1/reports/clients/{id}", {
        params: { path: { id: r.client.id }, query: { period: r.period, format: "xlsx" } },
        parseAs: "blob",
      });
      if (!result.response.ok || !(result.data instanceof Blob)) {
        throw new ApiError(result.response.status, null);
      }
      const file =
        fileNameFrom(result.response.headers.get("Content-Disposition")) ??
        excelFileName(r.client.name, r.period);
      const url = URL.createObjectURL(result.data);
      const a = document.createElement("a");
      a.href = url;
      a.download = file;
      a.click();
      URL.revokeObjectURL(url);
      return file;
    },
  });

  const failed = clients.error || periods.error || report.error;
  if (failed) {
    return (
      <>
        <PageHeader context={CONTEXT} title="Informe de cliente" />
        <Sheet title="Informe">
          <LoadFailed
            what="el informe"
            onRetry={() => {
              void clients.refetch();
              void periods.refetch();
              void report.refetch();
            }}
          />
        </Sheet>
      </>
    );
  }
  if (clients.data && active.length === 0) {
    return (
      <>
        <PageHeader context={CONTEXT} title="Aún no hay clientes." />
        <Sheet title="Informe">
          <EmptyState
            message="Los informes son por cliente."
            why="Da de alta los clientes y sus proyectos en Catálogo."
            action={
              <Button asChild>
                <Link to="/catalog">Ir a Catálogo</Link>
              </Button>
            }
          />
        </Sheet>
      </>
    );
  }
  const r = report.data;
  if (!r || !periods.data) {
    return (
      <>
        <PageHeader context={CONTEXT} title="Informe de cliente" />
        <p className="text-graphite">Cargando…</p>
      </>
    );
  }
  const headline = reportHeadline(r);
  const draft = r.status === "open";
  const year = parseIsoDay(today).year;

  return (
    <>
      <div className="print:hidden">
        <PageHeader
          context={CONTEXT}
          title={headline.title}
          lead={headline.lead}
          action={
            <>
              <div className="flex gap-2">
                <Button
                  variant="primary"
                  size="lg"
                  className="flex-1"
                  onClick={() => window.print()}
                >
                  {draft ? "Imprimir borrador" : "Descargar PDF"}
                </Button>
                <Button size="lg" disabled={excel.isPending} onClick={() => excel.mutate(r)}>
                  Excel
                </Button>
              </div>
              {excel.data ? (
                <span
                  role="status"
                  className="type-caption rounded-sm bg-highlighter-soft px-2.5 py-1"
                >
                  Descargado {excel.data}.
                </span>
              ) : excel.error ? (
                <span role="alert" className="type-caption text-red-pencil">
                  No se pudo descargar el Excel. Prueba otra vez.
                </span>
              ) : (
                <span className="type-caption text-graphite">
                  El PDF sale del diálogo de impresión: elige «Guardar como PDF».
                </span>
              )}
            </>
          }
        />
        <div className="mb-6 flex flex-wrap items-center gap-3 @max-[760px]:[&>select]:flex-[1_1_100%]">
          <select
            aria-label="Cliente"
            value={clientId}
            onChange={(e) => setSearch({ client: e.target.value })}
            className="h-10 min-w-0 rounded-md bg-transparent px-3 shadow-[inset_0_0_0_1px_var(--rule)]"
          >
            {active.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Mes"
            value={period}
            onChange={(e) => setSearch({ period: e.target.value })}
            className="h-10 min-w-0 rounded-md bg-transparent px-3 shadow-[inset_0_0_0_1px_var(--rule)]"
          >
            {periods.data.map((p) => (
              <option key={p.period} value={p.period}>
                {monthOption(p.period, p.status, year)}
              </option>
            ))}
          </select>
          <fieldset className="flex flex-wrap gap-2 border-0 p-0" aria-label="Detalle">
            {LEVELS.map((l) => (
              <button
                key={l.id}
                type="button"
                aria-pressed={level === l.id}
                onClick={() => setSearch({ level: l.id })}
                className={cn(
                  "h-10 cursor-pointer rounded-md border-0 px-4",
                  level === l.id
                    ? "bg-highlighter font-strong text-accent-foreground"
                    : "bg-transparent text-ink shadow-[inset_0_0_0_1px_var(--rule)]",
                )}
              >
                {l.label}
              </button>
            ))}
          </fieldset>
        </div>
      </div>
      <div className="overflow-x-auto print:overflow-visible">
        <ReportDocument report={r} level={level} today={today} />
      </div>
    </>
  );
}

/** Tablas del documento: columnas fijas para las cifras (DESIGN.md › Reglas de detalle). */
const TABLE = "w-full table-fixed border-collapse text-[15px] leading-5";
const TH = "py-2 text-left text-[13px] leading-5 font-normal text-graphite";
const NUM = "text-right tabular-nums whitespace-nowrap";
const TD = "border-b border-rule py-2.5 align-baseline";
const SUB =
  "border-b border-dashed border-rule py-1 pl-5 align-baseline text-sm leading-5 text-graphite";

/** El documento A4: papel, siempre con la paleta clara (DESIGN.md › Vista previa imprimible). */
function ReportDocument(props: { report: ClientReport; level: ReportLevel; today: string }) {
  const r = props.report;
  const draft = r.status === "open";
  const showTasks = props.level !== "projects";
  const showPRs = props.level === "prs";
  const empty = r.projects.length === 0 && r.adjustments.length === 0;
  return (
    <article
      data-doc
      aria-label="Vista previa del informe"
      className={cn(
        "report-paper box-border min-w-[600px] max-w-[794px] rounded-sm px-16 pt-14 pb-12 shadow-[0_0_0_1px_var(--rule)] @max-[760px]:px-5 @max-[760px]:pt-7",
        "print:min-w-0 print:max-w-none print:p-0 print:shadow-none",
        draft && "[font-variation-settings:'CASL'_1]",
      )}
    >
      {draft ? (
        <p className="mb-6 rounded-sm px-3 py-2 text-sm leading-5 text-graphite shadow-[inset_0_0_0_1px_var(--graphite)]">
          Borrador: las cifras pueden cambiar hasta el cierre.
        </p>
      ) : null}
      <div className="flex flex-wrap justify-between gap-4 text-[13px] leading-5 text-graphite">
        <span>Hiberus Industria 5.0</span>
        <span>{issuedLine(r, props.today)}</span>
      </div>
      <h2 className="mt-7 text-[36px] leading-[44px] font-strong tracking-[-0.015em]">
        {r.client.name}
      </h2>
      <p className="mt-1 text-lg leading-[26px] text-graphite">
        Uso de inteligencia artificial en {periodLabel(r.period)}
      </p>
      {empty ? (
        <p className="mt-5 max-w-[600px] text-lg leading-7">
          Sin uso de IA imputado a {r.client.name} en {periodLabel(r.period)}.
        </p>
      ) : (
        <>
          <p className="mt-5 max-w-[600px] text-lg leading-7">{reportSummary(r)}</p>
          <ProjectsTable report={r} />
          {r.adjustments.length > 0 ? <AdjustmentsTable report={r} /> : null}
          {showTasks
            ? r.projects.map((p) => (
                <section key={p.projectId} className="mt-9 break-inside-avoid-page">
                  <h3 className="border-b border-ink pb-1.5 text-lg leading-6 font-strong">
                    {p.name}
                  </h3>
                  {showPRs && projectModels(p) ? (
                    <p className="mt-1.5 text-sm leading-5 text-graphite">
                      Modelos: {projectModels(p)}
                    </p>
                  ) : null}
                  <TasksTable project={p} showPRs={showPRs} />
                </section>
              ))
            : null}
        </>
      )}
      <footer className="mt-10 border-t border-rule pt-4 text-[13px] leading-5 text-graphite">
        <p>
          <strong className="font-strong">Cómo leer este informe.</strong> El coste de IA es lo que
          Hiberus paga por ese uso a cada proveedor: créditos a su precio o tarifa por token. La
          tarifa API es lo que costaría el mismo uso pagado directamente a la API de cada proveedor,
          a su precio público, y se da solo como referencia. Las horas son las imputadas en Redmine.
        </p>
        {showPRs ? (
          <p className="mt-2">
            Cada issue lleva las PR que la resuelven; su coste está en el de la issue, desde que se
            crea su rama hasta que se integra.
          </p>
        ) : null}
        {r.totals.unpricedEvents > 0 ? (
          <p className="mt-2">
            Los usos con un modelo sin precio cuentan a 0 €: no hay tarifa con la que valorarlos.
          </p>
        ) : null}
        {r.adjustments.length > 0 ? (
          <p className="mt-2">
            Los ajustes son usos de meses ya cerrados que llegaron o cambiaron después de su cierre.
          </p>
        ) : null}
        <p className="mt-2">{figuresLine(r, props.today)}</p>
      </footer>
    </article>
  );
}

/** Columnas del resumen: proyecto y cuatro cifras. */
function SummaryCols() {
  return (
    <colgroup>
      <col className="w-[40%]" />
      <col className="w-[15%]" />
      <col className="w-[15%]" />
      <col className="w-[15%]" />
      <col className="w-[15%]" />
    </colgroup>
  );
}

function ProjectsTable(props: { report: ClientReport }) {
  const r = props.report;
  return (
    <table aria-label="Por proyecto" className={cn(TABLE, "mt-7")}>
      <SummaryCols />
      <thead>
        <tr className="border-b border-ink">
          <th className={TH}>Proyecto</th>
          <th className={cn(TH, "text-right")}>Horas</th>
          <th className={cn(TH, "text-right")}>Coste de IA</th>
          <th className={cn(TH, "text-right")}>IA por hora</th>
          <th className={cn(TH, "text-right")}>Tarifa API</th>
        </tr>
      </thead>
      <tbody>
        {r.projects.map((p) => (
          <Fragment key={p.projectId}>
            <tr>
              <td className={cn(TD, "font-strong")}>{p.name}</td>
              <td className={cn(TD, NUM)}>{formatReportHours(p.hours)}</td>
              <td className={cn(TD, NUM, "font-strong")}>{formatEuros(p.costEur)}</td>
              <td className={cn(TD, NUM)}>{formatPerHour(p.eurPerHour)}</td>
              <td className={cn(TD, NUM, "text-graphite")}>{formatEuros(p.apiCostEur)}</td>
            </tr>
            {p.unpricedEvents > 0 ? (
              <tr>
                <td colSpan={5} className={SUB}>
                  {unpricedLine(p.unpricedEvents)}
                </td>
              </tr>
            ) : null}
          </Fragment>
        ))}
      </tbody>
      <tfoot>
        <tr className="border-t border-ink font-strong">
          <td className="py-2.5">Total</td>
          <td className={cn("py-2.5", NUM)}>{formatReportHours(r.totals.hours)}</td>
          <td className={cn("py-2.5", NUM)}>{formatEuros(r.totals.costEur)}</td>
          <td className={cn("py-2.5", NUM)}>{formatPerHour(r.totals.eurPerHour)}</td>
          <td className={cn("py-2.5 text-graphite", NUM)}>{formatEuros(r.totals.apiCostEur)}</td>
        </tr>
      </tfoot>
    </table>
  );
}

/** Ajustes de meses anteriores que publicó este cierre (D194), aparte del total del mes. */
function AdjustmentsTable(props: { report: ClientReport }) {
  return (
    <table aria-label="Ajustes de meses anteriores" className={cn(TABLE, "mt-6")}>
      <SummaryCols />
      <thead>
        <tr className="border-b border-ink">
          <th className={TH} colSpan={2}>
            Ajustes de meses anteriores
          </th>
          <th className={cn(TH, "text-right")}>Coste de IA</th>
          <th className={TH} />
          <th className={cn(TH, "text-right")}>Tarifa API</th>
        </tr>
      </thead>
      <tbody>
        {props.report.adjustments.map((a) => (
          <tr key={`${a.adjustsPeriod}|${a.projectId}`} className="last:[&>td]:border-b-0">
            <td className={TD} colSpan={2}>
              {a.projectName}, {periodLabel(a.adjustsPeriod)}
            </td>
            <td className={cn(TD, NUM)}>{signedEuros(a.costEur)}</td>
            <td className={TD} />
            <td className={cn(TD, NUM, "text-graphite")}>{signedEuros(a.apiCostEur)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Tareas de Redmine de un proyecto y, en el nivel más detallado, sus issues con sus PR (D195). */
function TasksTable(props: { project: ReportProject; showPRs: boolean }) {
  const p = props.project;
  return (
    <table aria-label={`Tareas de ${p.name}`} className={cn(TABLE, "mt-2")}>
      <colgroup>
        <col className="w-[46%]" />
        <col className="w-[18%]" />
        <col className="w-[18%]" />
        <col className="w-[18%]" />
      </colgroup>
      <thead>
        <tr className="border-b border-rule">
          <th className={TH}>Tarea de Redmine</th>
          <th className={cn(TH, "text-right")}>Horas</th>
          <th className={cn(TH, "text-right")}>Coste de IA</th>
          <th className={cn(TH, "text-right")}>IA por hora</th>
        </tr>
      </thead>
      <tbody>
        {p.tasks.map((t) => (
          <Fragment key={t.chargeCodeId ?? "none"}>
            <tr>
              <td className={cn(TD, "py-2")}>{taskName(t)}</td>
              <td className={cn(TD, NUM, "py-2")}>{formatReportHours(t.hours)}</td>
              <td className={cn(TD, NUM, "py-2")}>{formatEuros(t.costEur)}</td>
              <td className={cn(TD, NUM, "py-2")}>{formatPerHour(t.eurPerHour)}</td>
            </tr>
            {props.showPRs
              ? t.workItems.map((w) => (
                  <tr key={w.workItemId}>
                    <td className={SUB} colSpan={2}>
                      <span className="mono text-[13px]">{workItemRef(w)}</span> {w.title}
                      {pullRequestsLine(w) ? (
                        <span className="block text-[13px]">{pullRequestsLine(w)}</span>
                      ) : null}
                    </td>
                    <td className={cn(SUB, NUM, "pl-0")}>{formatEuros(w.costEur)}</td>
                    <td className={SUB} />
                  </tr>
                ))
              : null}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}
