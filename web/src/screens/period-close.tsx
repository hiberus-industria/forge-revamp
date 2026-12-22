import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp, useCurrentMe } from "../app-context.tsx";
import { LoadFailed, PageHeader, Sheet, Sheets } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { cn } from "../lib/utils.ts";
import { formatEuros, formatLongDay, formatNumber } from "../locale.ts";
import { ModelRow } from "./catalog-decide.tsx";
import type { ModelAlias } from "./catalog-model.ts";
import { problemText, useClients } from "./catalog-queries.ts";
import { REASONS } from "./health-model.ts";
import {
  axisDays,
  blockers,
  type CalendarDay,
  type CellKind,
  canClose,
  closeNeedsPreview,
  closeNote,
  historyRows,
  lastClosed,
  type PeriodChecklist,
  type PeriodSummary,
  type PersonRow,
  periodHeadline,
  periodMonthName,
  personRows,
  pickPeriod,
  subscriptionRows,
  subscriptionsTitle,
  todayIso,
} from "./period-close-model.ts";
import { fetchReport } from "./report-model.ts";

const PERIODS = ["periods"] as const;

/** Rejilla de tres columnas (DESIGN.md › Layout): etiqueta · tira o valor · nota al margen. */
const ROW =
  "grid grid-cols-[minmax(180px,220px)_minmax(0,1fr)_minmax(180px,240px)] items-center gap-x-6 gap-y-2 border-b border-rule py-3.5 last:border-b-0 @max-[760px]:grid-cols-1";

const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/**
 * Cierre de mes (D50, visual-direction § Cierre de mes): el momento en que todo el mes pasa a ser
 * definitivo. Lo que bloquea (modelos y usos sin valorar), los días de cada persona, el total por
 * suscripción con los ajustes, los informes del mes cerrado y los meses cerrados.
 */
export function PeriodCloseScreen() {
  const { api } = useApp();
  const today = todayIso();
  const context = (month: string | null) =>
    month
      ? `Cierre de ${month}, ${formatLongDay(today)}`
      : `Cierre de mes, ${formatLongDay(today)}`;
  const periods = useQuery({
    queryKey: PERIODS,
    queryFn: async () => unwrap(await api.GET("/v1/periods")).items,
  });
  // El mes elegido se queda al cerrar o reabrir (la página no salta a otro mes).
  const [chosen, setChosen] = useState<string | null>(null);
  const period = chosen ?? (periods.data ? pickPeriod(periods.data) : null);

  if (periods.error) {
    return (
      <>
        <PageHeader context={context(null)} title="Cierre de mes" />
        <Sheet title="Meses">
          <LoadFailed what="los meses" onRetry={() => void periods.refetch()} />
        </Sheet>
      </>
    );
  }
  if (!periods.data) {
    return (
      <>
        <PageHeader context={context(null)} title="Cierre de mes" />
        <p className="text-graphite">Cargando…</p>
      </>
    );
  }
  if (!period) {
    return (
      <PageHeader
        context={context(null)}
        title="Aún no hay ningún mes que cerrar."
        lead="El primero es el del lanzamiento de Forge."
      />
    );
  }
  return (
    <PeriodView
      key={period}
      period={period}
      periods={periods.data}
      context={context(periodMonthName(period))}
      onChoose={setChosen}
    />
  );
}

function PeriodView(props: {
  period: string;
  periods: readonly PeriodSummary[];
  context: string;
  onChoose: (period: string) => void;
}) {
  const { api } = useApp();
  const me = useCurrentMe();
  const queryClient = useQueryClient();
  const { period } = props;
  const today = todayIso();
  const month = periodMonthName(period);
  const year = Number(period.slice(0, 4));

  const checklist = useQuery({
    queryKey: [...PERIODS, period, "checklist"],
    queryFn: async () =>
      unwrap(await api.GET("/v1/periods/{period}/checklist", { params: { path: { period } } })),
  });
  const calendar = useQuery({
    queryKey: ["work-calendar", year],
    queryFn: async () =>
      unwrap(await api.GET("/v1/work-calendar", { params: { query: { year } } })),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const [armed, setArmed] = useState(false);
  const [justClosed, setJustClosed] = useState(false);
  const [reopening, setReopening] = useState(false);

  const refresh = () =>
    Promise.all(
      [PERIODS, ["me"], ["dashboards"], ["timesheets"]].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );
  const close = useMutation({
    mutationFn: async () =>
      unwrap(await api.POST("/v1/periods/{period}/close", { params: { path: { period } } })),
    onSuccess: async () => {
      props.onChoose(period);
      setArmed(false);
      setJustClosed(true);
      await refresh();
    },
  });

  if (checklist.error) {
    return (
      <>
        <PageHeader context={props.context} title={capital(month)} />
        <Sheet title="Lo que falta para cerrar">
          <LoadFailed what="los datos del cierre" onRetry={() => void checklist.refetch()} />
        </Sheet>
      </>
    );
  }
  if (!checklist.data) {
    return (
      <>
        <PageHeader context={props.context} title={capital(month)} />
        <p className="text-graphite">Cargando…</p>
      </>
    );
  }
  const c = checklist.data;
  const preview = armed && c.status === "open" && closeNeedsPreview(c);
  const headline = periodHeadline(c, preview);
  const closed = c.status === "closed";
  const reopenable = closed && lastClosed(props.periods) === period;

  const onClose = () => {
    if (!canClose(c)) return;
    if (closeNeedsPreview(c) && !preview) {
      setArmed(true);
      document.getElementById("days")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    close.mutate();
  };

  const action: ReactNode = closed ? (
    reopenable ? (
      <>
        <Button size="lg" onClick={() => setReopening(true)} disabled={reopening}>
          Reabrir {month}
        </Button>
        <span className="type-caption text-graphite">
          Solo se puede reabrir el último mes cerrado.
        </span>
      </>
    ) : null
  ) : (
    <>
      {preview ? (
        <div className="flex gap-2">
          <Button
            variant="primary"
            size="lg"
            className="flex-1"
            disabled={close.isPending}
            onClick={onClose}
          >
            Cerrar así
          </Button>
          <Button size="lg" disabled={close.isPending} onClick={() => setArmed(false)}>
            Esperar
          </Button>
        </div>
      ) : (
        <Button
          variant="primary"
          size="lg"
          disabled={!canClose(c) || close.isPending}
          onClick={onClose}
        >
          Cerrar {month}
        </Button>
      )}
      <span className="type-caption text-graphite">{closeNote(c, preview)}</span>
      {close.error ? (
        <span role="alert" className="type-caption text-red-pencil">
          {problemText(close.error, "No se pudo cerrar. Prueba otra vez.")}
        </span>
      ) : null}
    </>
  );

  return (
    <>
      <PageHeader
        context={props.context}
        title={headline.title}
        lead={headline.lead}
        action={action}
      />
      <Sheets>
        {reopening ? (
          <ReopenForm
            period={period}
            onDone={async () => {
              setReopening(false);
              setJustClosed(false);
              await refresh();
            }}
            onCancel={() => setReopening(false)}
          />
        ) : null}
        <ModelsSheet checklist={c} />
        <UnvaluedSheet checklist={c} />
        <DaysSheet
          checklist={c}
          calendar={calendar.data?.days ?? []}
          today={today}
          preview={preview}
          animate={justClosed}
        />
        <SubscriptionsSheet checklist={c} />
        {closed ? <ReportsSheet period={period} /> : null}
        <HistorySheet periods={props.periods} me={me.name} today={today} />
      </Sheets>
    </>
  );
}

function ReopenForm(props: { period: string; onDone: () => Promise<void>; onCancel: () => void }) {
  const { api } = useApp();
  const id = useId();
  const [reason, setReason] = useState("");
  const reopen = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.POST("/v1/periods/{period}/reopen", {
          params: { path: { period: props.period } },
          body: { reason: reason.trim() },
        }),
      ),
    onSuccess: props.onDone,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (reason.trim()) reopen.mutate();
  };
  return (
    <form aria-label="Reabrir el mes" onSubmit={submit}>
      <Sheet
        title="¿Por qué lo reabres?"
        aside="Queda en el historial. Al volver a cerrarlo, sus cifras se guardan como una versión nueva."
      >
        <label htmlFor={id} className="sr-only">
          Motivo
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <input
            id={id}
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Por ejemplo: faltaban días de Diego"
            className="h-10 min-w-0 flex-[1_1_320px] rounded-md bg-paper px-3 shadow-[inset_0_0_0_1px_var(--rule)]"
          />
          <Button type="submit" disabled={!reason.trim() || reopen.isPending}>
            Reabrir
          </Button>
          <Button variant="link" type="button" onClick={props.onCancel}>
            Cancelar
          </Button>
        </div>
        {reopen.error ? (
          <p role="alert" className="type-caption mt-2 text-red-pencil">
            {problemText(reopen.error, "No se pudo reabrir. Prueba otra vez.")}
          </p>
        ) : null}
      </Sheet>
    </form>
  );
}

/**
 * Modelos sin decidir del mes (bloquean, D192): la misma fila de decisión que en Catálogo. Lo
 * decidido en esta visita se queda en su sitio, en tinta.
 */
function ModelsSheet(props: { checklist: PeriodChecklist }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const c = props.checklist;
  const [decided, setDecided] = useState<ReadonlyMap<string, ModelAlias>>(new Map());
  const pending = c.undecidedModels.map((m) => m.aliasId);
  const aliases = useQuery({
    queryKey: ["model-aliases", "pending"],
    queryFn: async () =>
      unwrap(await api.GET("/v1/model-aliases", { params: { query: { status: "pending" } } }))
        .items,
    enabled: pending.length > 0,
  });
  const ids = new Set([...pending, ...decided.keys()]);
  if (ids.size === 0) return null;
  const rows = [...ids]
    .map((id) => decided.get(id) ?? aliases.data?.find((a) => a.id === id))
    .filter((a): a is ModelAlias => !!a);
  const open = pending.filter((id) => !decided.has(id)).length;
  const month = periodMonthName(c.period);
  return (
    <Sheet
      title={
        open === 0
          ? "Modelos decididos"
          : `${open} ${open === 1 ? "modelo sin decidir" : "modelos sin decidir"}`
      }
      aside={open > 0 ? <span className="pencil-red">Impide cerrar {month}.</span> : undefined}
    >
      {aliases.error ? (
        <LoadFailed what="los modelos" onRetry={() => void aliases.refetch()} />
      ) : (
        <ul aria-label="Modelos sin decidir" className="flex flex-col">
          {rows.map((alias) => (
            <ModelRow
              key={alias.id}
              alias={alias}
              onDecided={(next) => {
                setDecided((m) => new Map(m).set(next.id, next));
                void queryClient.invalidateQueries({ queryKey: PERIODS });
              }}
            />
          ))}
        </ul>
      )}
    </Sheet>
  );
}

/** Usos sin valorar por otros motivos que un modelo (bloquean, D192); el detalle está en Salud. */
function UnvaluedSheet(props: { checklist: PeriodChecklist }) {
  const c = props.checklist;
  const total = blockers(c).unvalued;
  if (c.status === "closed" || total === 0) return null;
  const reasons = Object.entries(c.unvalued.byReason).filter(
    ([reason, n]) => n > 0 && (c.undecidedModels.length === 0 || reason !== "model_pending"),
  );
  return (
    <Sheet
      title={`${formatNumber(total)} ${total === 1 ? "uso sin valorar" : "usos sin valorar"}`}
      aside={<span className="pencil-red">Impide cerrar {periodMonthName(c.period)}.</span>}
    >
      <ul aria-label="Usos sin valorar" className="flex flex-col">
        {reasons.map(([reason, n]) => (
          <li key={reason} className={ROW}>
            <span className="font-strong">{capital(REASONS[reason]?.[0] ?? reason)}</span>
            <span className="num text-left">
              {formatNumber(n)} {n === 1 ? "uso" : "usos"}
            </span>
            <span className="pencil type-caption">
              <Link to="/health" className="underline underline-offset-3">
                Míralo en Salud
              </Link>
            </span>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

const CELL: Record<CellKind, string> = {
  confirmed: "bg-ink",
  unconfirmed: "hatch",
  hollow: "bg-transparent shadow-[inset_0_0_0_1.5px_var(--ink)]",
  idle: "shadow-[inset_0_-2px_0_var(--rule)]",
  blank: "",
};

const LEGEND: { kind: CellKind; label: string }[] = [
  { kind: "confirmed", label: "confirmado" },
  { kind: "unconfirmed", label: "con uso, sin confirmar" },
  { kind: "idle", label: "sin uso de IA" },
];

/** Días confirmados por persona (D50): no bloquean; el manager no confirma por nadie. */
function DaysSheet(props: {
  checklist: PeriodChecklist;
  calendar: readonly CalendarDay[];
  today: string;
  preview: boolean;
  animate: boolean;
}) {
  const c = props.checklist;
  const rows = personRows({
    checklist: c,
    calendar: props.calendar,
    today: props.today,
    armed: props.preview,
  });
  const axis = axisDays(c.period, props.calendar, props.today);
  const hollow = rows.some((r) => r.cells.some((x) => x.kind === "hollow"));
  const legend = hollow
    ? [
        ...LEGEND.slice(0, 2),
        {
          kind: "hollow" as const,
          label: c.status === "closed" ? "cerrado sin confirmar" : "se cierra sin confirmar",
        },
        ...LEGEND.slice(2),
      ]
    : LEGEND;
  return (
    <section
      id="days"
      aria-labelledby="h-days"
      className="min-w-0 rounded-md bg-sheet px-7 py-6 @max-[760px]:px-4 @max-[760px]:py-5"
    >
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2">
        <h2 id="h-days" className="type-title">
          Días confirmados por persona
        </h2>
        <span className="type-caption flex flex-wrap gap-x-4 gap-y-1 text-graphite">
          {legend.map((l) => (
            <span key={l.kind} className="inline-flex items-center gap-1.5">
              <span className={cn("inline-block h-3 w-3 rounded-sm", CELL[l.kind])} />
              {l.label}
            </span>
          ))}
        </span>
      </div>
      {rows.length === 0 ? (
        <p className="text-graphite">Nadie ha usado IA en {periodMonthName(c.period)}.</p>
      ) : (
        <div>
          <div className={cn(ROW, "py-1 @max-[760px]:hidden")} aria-hidden>
            <span />
            <span className="grid grid-cols-31 gap-[3px]">
              {axis.map((d) => (
                <span
                  key={d.day}
                  className={cn(
                    "type-day-number whitespace-nowrap text-graphite",
                    d.off && "opacity-45",
                    d.today && "highlight-label text-ink",
                  )}
                >
                  {d.label || (d.today ? d.day : "")}
                </span>
              ))}
            </span>
            <span />
          </div>
          <ul aria-label="Días confirmados por persona" className="flex flex-col">
            {rows.map((r, i) => (
              <PersonLine key={r.key} row={r} index={i} animate={props.animate} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function PersonLine(props: { row: PersonRow; index: number; animate: boolean }) {
  const { row } = props;
  return (
    <li className={cn(ROW, row.selected && "rounded-sm bg-highlighter-soft")}>
      <span className="min-w-0">
        <span className="block truncate font-strong">{row.name}</span>
        <span className="type-caption block text-graphite">{row.count}</span>
      </span>
      <span
        role="img"
        className="grid grid-cols-31 gap-[3px]"
        aria-label={`${row.name}: ${row.count} confirmados`}
      >
        {row.cells.map((cell) => (
          <span
            key={cell.day}
            className={cn("pen block h-5 rounded-sm", CELL[cell.kind])}
            style={
              props.animate
                ? { transitionDelay: `${Math.min((props.index * 31 + cell.day) * 6, 1200)}ms` }
                : undefined
            }
          />
        ))}
      </span>
      <span className="type-caption flex flex-col gap-1">
        {row.notes.map((n) => (
          <span
            key={n.text}
            className={cn(
              "pen",
              n.tone === "red" ? "pencil-red" : n.tone === "ink" ? "ink" : "pencil",
            )}
          >
            {n.text}
            {n.health ? (
              <>
                {" "}
                <Link to="/health" className="underline underline-offset-3">
                  Salud
                </Link>
              </>
            ) : null}
          </span>
        ))}
      </span>
    </li>
  );
}

/** Total por suscripción en euros y en dólares, con los ajustes y los usos sin precio (D55, D103). */
function SubscriptionsSheet(props: { checklist: PeriodChecklist }) {
  const c = props.checklist;
  const rows = subscriptionRows(c);
  const closed = c.status === "closed";
  return (
    <Sheet title={subscriptionsTitle(c)}>
      {rows.length === 0 ? (
        <p className="text-graphite">Sin uso de IA valorado en {periodMonthName(c.period)}.</p>
      ) : (
        <ul aria-label="Total por suscripción" className="flex flex-col">
          {rows.map((r) => (
            <li key={r.key} className={ROW}>
              <span className="min-w-0">
                <span className="block truncate font-strong">{r.name}</span>
                <span className="type-caption block text-graphite">{r.meta}</span>
              </span>
              <span className="flex min-w-0 items-center gap-3">
                <span className="block min-w-0 flex-1">
                  <span
                    className={cn(
                      "pen block h-2.5 rounded-sm",
                      closed && !r.adjustment ? "bg-ink" : "bg-graphite",
                    )}
                    style={{ width: `${r.bar.toFixed(1)}%` }}
                  />
                </span>
                <span
                  className={cn(
                    "num pen w-28 flex-none font-strong",
                    closed ? "ink" : "pencil text-ink",
                  )}
                >
                  {r.eur}
                </span>
                <span className="num type-caption w-24 flex-none text-graphite">{r.usd}</span>
              </span>
              <span className="pencil type-caption">{r.note}</span>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

/** «Informes de <mes>»: uno por cliente con uso en el mes, listo para preparar (D49). */
function ReportsSheet(props: { period: string }) {
  const { api } = useApp();
  const clients = useClients();
  const list = (clients.data ?? []).filter((c) => !c.archived);
  const reports = useQueries({
    queries: list.map((client) => ({
      queryKey: ["reports", client.id, props.period],
      queryFn: () => fetchReport(api, client.id, props.period),
    })),
  });
  const month = periodMonthName(props.period);
  const ready = list
    .map((client, i) => ({ client, report: reports[i]?.data }))
    .filter((x) => x.report && (x.report.projects.length > 0 || x.report.adjustments.length > 0));
  const loading = clients.isPending || reports.some((r) => r.isPending);
  return (
    <Sheet title={`Informes de ${month}, listos para enviar`}>
      {clients.error ? (
        <LoadFailed what="los clientes" onRetry={() => void clients.refetch()} />
      ) : loading ? (
        <p className="text-graphite">Cargando…</p>
      ) : ready.length === 0 ? (
        <p className="text-graphite">Ningún cliente tuvo uso de IA en {month}.</p>
      ) : (
        <ul aria-label={`Informes de ${month}`} className="flex flex-col">
          {ready.map(({ client, report }) => (
            <li key={client.id} className={ROW}>
              <span className="min-w-0">
                <span className="block truncate font-strong">{client.name}</span>
                <span className="type-caption block text-graphite">
                  {report?.projects.length === 1
                    ? "1 proyecto"
                    : `${report?.projects.length ?? 0} proyectos`}
                </span>
              </span>
              <span className="num ink text-left font-strong">
                {report ? formatEuros(report.totals.costEur) : ""}
              </span>
              <span>
                <Link
                  to="/reports"
                  search={{ client: client.id, period: props.period }}
                  className="underline underline-offset-3"
                >
                  Preparar el informe
                </Link>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

/** Meses cerrados: versión, quién lo cerró, la reapertura con su motivo y sus informes. */
function HistorySheet(props: { periods: readonly PeriodSummary[]; me: string; today: string }) {
  const rows = historyRows(props.periods, props.me, props.today);
  return (
    <Sheet title="Meses cerrados">
      {rows.length === 0 ? (
        <p className="text-graphite">Aún no se ha cerrado ningún mes.</p>
      ) : (
        <ul aria-label="Meses cerrados" className="flex flex-col">
          {rows.map((r) => (
            <li key={r.period} className={ROW}>
              <span className="min-w-0">
                <span className="block font-strong">{r.month}</span>
                <span className="type-caption block text-graphite">{r.version}</span>
              </span>
              <span className="min-w-0">{r.what}</span>
              <span>
                {r.reports ? (
                  <Link
                    to="/reports"
                    search={{ period: r.period }}
                    className="underline underline-offset-3"
                  >
                    Informes de cliente
                  </Link>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
