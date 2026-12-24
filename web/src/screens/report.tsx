import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Download, Printer } from "lucide-react";
import { Fragment } from "react";
import { ApiError } from "../api/client.ts";
import { reading } from "../api/reading.ts";
import { useApp } from "../app-context.tsx";
import { FilterBar } from "../components/filters.tsx";
import { Empty, LoadFailed, Loading, PageHeader, Section } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { NativeSelect } from "../components/ui/native-select.tsx";
import { Segmented } from "../components/ui/segmented.tsx";
import { cn } from "../lib/utils.ts";
import { formatEuros, parseIsoDay } from "../locale.ts";
import { clientLabel } from "./catalog-model.ts";
import { useClients } from "./catalog-queries.ts";
import { lastClosed, todayIso } from "./period-close-model.ts";
import { useClientReports, usePeriods } from "./period-queries.ts";
import {
  type ClientReport,
  excelFileName,
  fetchReport,
  figuresLine,
  fileNameFrom,
  formatPerHour,
  formatReportHours,
  hasReport,
  issuedLine,
  LEVELS,
  monthOption,
  periodLabel,
  projectModels,
  pullRequestsLine,
  type ReportLevel,
  type ReportProject,
  reportClients,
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

const CRUMB = "Informe de cliente";

/**
 * Informe de cliente (D49, D69, visual-direction § Informe de cliente): la vista previa del documento
 * tal y como se imprime, siempre en claro. «Guardar PDF» abre el diálogo de impresión, que deja
 * solo la hoja; «Excel» lo descarga. Mes abierto = borrador. Sin nombres de personas.
 */
export function ReportsScreen() {
  const { api } = useApp();
  const search = useSearch({ strict: false }) as ReportsSearch;
  const navigate = useNavigate();
  const today = todayIso();
  const clients = useClients();
  const periods = usePeriods();
  const allClients = reading(clients);
  const months = reading(periods);
  const period =
    search.period ??
    (months.data ? (lastClosed(months.data) ?? months.data[0]?.period) : undefined);
  const archived = (allClients.data ?? []).filter((c) => c.archived);
  const archivedReports = useClientReports(archived, period);
  const archivedInMonth = archived.filter((c, i) => {
    const query = archivedReports[i];
    if (!query) return false;
    // Si no se pudo leer, sale: no se sabe que no tuviera uso (D220).
    const { data, failed } = reading(query);
    return failed || (data !== undefined && hasReport(c, data));
  });
  const offered = reportClients(
    allClients.data ?? [],
    new Set(archivedInMonth.map((c) => c.id)),
    search.client,
  );
  const clientId = search.client ?? offered[0]?.id;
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

  const { data: r, failed: reportFailed } = reading(report);
  const failed = allClients.failed || months.failed || reportFailed;
  const nobody = allClients.data !== undefined && offered.length === 0;
  if (failed || nobody || !r || !months.data) {
    return (
      <>
        <PageHeader
          crumb={CRUMB}
          title={failed ? "Informe de cliente" : nobody ? "Aún no hay clientes" : null}
        />
        <Section title="Informe">
          {failed ? (
            <LoadFailed
              what="los datos del informe"
              onRetry={() => {
                void clients.refetch();
                void periods.refetch();
                void report.refetch();
              }}
            />
          ) : nobody ? (
            <Empty
              message="Los informes son por cliente y aún no hay ninguno."
              action={
                <Button asChild>
                  <Link to="/catalog">Ir a Catálogo</Link>
                </Button>
              }
            />
          ) : (
            <Loading />
          )}
        </Section>
      </>
    );
  }
  const headline = reportHeadline(r);
  const draft = r.status === "open";
  const year = parseIsoDay(today).year;

  return (
    <>
      <div className="flex flex-col gap-5 print:hidden">
        <PageHeader
          crumb={CRUMB}
          title={headline.title}
          lead={excel.error ? "No se pudo descargar el Excel. Prueba otra vez." : headline.lead}
          actions={
            <>
              <Button disabled={excel.isPending} onClick={() => excel.mutate(r)}>
                <Download aria-hidden />
                <span className="max-md:sr-only">Excel</span>
              </Button>
              <Button variant="primary" onClick={() => window.print()}>
                <Printer aria-hidden />
                <span className="max-md:sr-only">
                  {draft ? "Imprimir borrador" : "Guardar PDF"}
                </span>
              </Button>
            </>
          }
        />
        <FilterBar>
          <NativeSelect
            aria-label="Cliente"
            className="basis-44 @xl:max-w-72 @xl:basis-auto"
            value={clientId}
            onChange={(e) => setSearch({ client: e.target.value })}
            options={offered.map((c) => ({ value: c.id, label: clientLabel(c) }))}
          />
          <NativeSelect
            aria-label="Mes"
            className="basis-32 @xl:basis-auto"
            value={period}
            onChange={(e) => setSearch({ period: e.target.value })}
            options={months.data.map((p) => ({
              value: p.period,
              label: monthOption(p.period, p.status, year),
            }))}
          />
          <Segmented
            label="Detalle"
            value={level}
            options={LEVELS}
            onChange={(id) => setSearch({ level: id })}
          />
        </FilterBar>
      </div>
      <ReportDocument report={r} level={level} today={today} />
    </>
  );
}

/** Tablas del documento: columnas fijas para las cifras (DESIGN.md › Listas y tablas). */
const TABLE = "w-full border-collapse [&_tr>*+*]:pl-3 @xl:[&_tr>*+*]:pl-5";
const TH = "type-caption py-2 text-left align-bottom font-normal text-graphite";
const NUM = "text-right tabular-nums whitespace-nowrap";
const TD = "border-b border-rule py-2.5 align-baseline";
const SUB =
  "type-caption border-b border-dashed border-rule py-1.5 pl-4! align-baseline text-graphite";
/** Lo que en móvil no cabe y no hace falta para leer la fila; al imprimir, siempre. */
const WIDE = "@max-xl:hidden print:table-cell";

/** El documento A4: papel, siempre con la paleta clara (DESIGN.md › Components). */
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
        "report-paper box-border w-full rounded-lg px-4 pt-6 pb-8 @xl:px-14 @xl:pt-12 @xl:pb-12",
        "print:max-w-none print:p-0",
        draft && "[font-variation-settings:'CASL'_1]",
      )}
    >
      {draft ? (
        <p className="type-caption mb-5 hidden rounded-md px-3 py-2 text-graphite shadow-[inset_0_0_0_1px_var(--graphite)] print:block">
          Borrador: las cifras pueden cambiar hasta el cierre.
        </p>
      ) : null}
      <div className="type-caption flex flex-wrap justify-between gap-x-4 text-graphite">
        <span>Hiberus Industria 5.0</span>
        <span>{issuedLine(r, props.today)}</span>
      </div>
      <h2 className="type-headline mt-6 text-balance">{r.client.name}</h2>
      <p className="mt-1 text-graphite">
        Uso de inteligencia artificial en {periodLabel(r.period)}
      </p>
      {empty ? (
        <p className="mt-4 max-w-[600px] text-[17px] leading-[26px] text-pretty">
          Sin uso de IA imputado a {r.client.name} en {periodLabel(r.period)}.
        </p>
      ) : (
        <>
          <p className="mt-4 max-w-[600px] text-[17px] leading-[26px] text-pretty">
            {reportSummary(r)}
          </p>
          <ProjectsTable report={r} />
          {r.adjustments.length > 0 ? <AdjustmentsTable report={r} /> : null}
          {showTasks
            ? r.projects.map((p) => (
                <section key={p.projectId} className="mt-9 break-inside-avoid-page">
                  <h3 className="type-title border-b border-ink pb-1.5">{p.name}</h3>
                  {showPRs && projectModels(p) ? (
                    <p className="type-caption mt-1.5 text-graphite">Modelos: {projectModels(p)}</p>
                  ) : null}
                  <TasksTable project={p} showPRs={showPRs} />
                </section>
              ))
            : null}
        </>
      )}
      <footer className="type-caption mt-10 border-t border-rule pt-4 text-pretty text-graphite">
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

function ProjectsTable(props: { report: ClientReport }) {
  const r = props.report;
  return (
    <table aria-label="Por proyecto" className={cn(TABLE, "mt-7")}>
      <thead>
        <tr className="border-b border-ink">
          <th className={TH}>Proyecto</th>
          <th className={cn(TH, "text-right")}>Horas</th>
          <th className={cn(TH, "text-right")}>Coste de IA</th>
          <th className={cn(TH, "text-right", WIDE)}>IA por hora</th>
          <th className={cn(TH, "text-right", WIDE)}>Tarifa API</th>
        </tr>
      </thead>
      <tbody>
        {r.projects.map((p) => (
          <Fragment key={p.projectId}>
            <tr>
              <td className={cn(TD, "font-strong")}>{p.name}</td>
              <td className={cn(TD, NUM)}>{formatReportHours(p.hours)}</td>
              <td className={cn(TD, NUM, "font-strong")}>{formatEuros(p.costEur)}</td>
              <td className={cn(TD, NUM, WIDE)}>{formatPerHour(p.eurPerHour)}</td>
              <td className={cn(TD, NUM, WIDE, "text-graphite")}>{formatEuros(p.apiCostEur)}</td>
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
          <td className={cn("py-2.5", NUM, WIDE)}>{formatPerHour(r.totals.eurPerHour)}</td>
          <td className={cn("py-2.5 text-graphite", NUM, WIDE)}>
            {formatEuros(r.totals.apiCostEur)}
          </td>
        </tr>
      </tfoot>
    </table>
  );
}

/** Ajustes de meses anteriores que publicó este cierre (D194), aparte del total del mes. */
function AdjustmentsTable(props: { report: ClientReport }) {
  return (
    <table aria-label="Ajustes de meses anteriores" className={cn(TABLE, "mt-6")}>
      <thead>
        <tr className="border-b border-ink">
          <th className={TH} colSpan={2}>
            Ajustes de meses anteriores
          </th>
          <th className={cn(TH, "text-right")}>Coste de IA</th>
          <th className={cn(TH, "text-right", WIDE)}>Tarifa API</th>
        </tr>
      </thead>
      <tbody>
        {props.report.adjustments.map((a) => (
          <tr key={`${a.adjustsPeriod}|${a.projectId}`} className="last:[&>td]:border-b-0">
            <td className={TD} colSpan={2}>
              {a.projectName}, {periodLabel(a.adjustsPeriod)}
            </td>
            <td className={cn(TD, NUM)}>{signedEuros(a.costEur)}</td>
            <td className={cn(TD, NUM, WIDE, "text-graphite")}>{signedEuros(a.apiCostEur)}</td>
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
      <thead>
        <tr className="border-b border-rule">
          <th className={TH}>Tarea de Redmine</th>
          <th className={cn(TH, "text-right")}>Horas</th>
          <th className={cn(TH, "text-right")}>Coste de IA</th>
          <th className={cn(TH, "text-right", WIDE)}>IA por hora</th>
        </tr>
      </thead>
      <tbody>
        {p.tasks.map((t) => (
          <Fragment key={t.chargeCodeId ?? "none"}>
            <tr>
              <td className={cn(TD, "py-2")}>{taskName(t)}</td>
              <td className={cn(TD, NUM, "py-2")}>{formatReportHours(t.hours)}</td>
              <td className={cn(TD, NUM, "py-2")}>{formatEuros(t.costEur)}</td>
              <td className={cn(TD, NUM, WIDE, "py-2")}>{formatPerHour(t.eurPerHour)}</td>
            </tr>
            {props.showPRs
              ? t.workItems.map((w) => (
                  <tr key={w.workItemId}>
                    <td className={SUB} colSpan={2}>
                      <span className="block text-ink">{w.title}</span>
                      {workItemRef(w)}
                      {pullRequestsLine(w) ? `, ${pullRequestsLine(w)}` : ""}
                    </td>
                    <td className={cn(SUB, NUM)}>{formatEuros(w.costEur)}</td>
                    <td className={cn(SUB, WIDE)} />
                  </tr>
                ))
              : null}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}
