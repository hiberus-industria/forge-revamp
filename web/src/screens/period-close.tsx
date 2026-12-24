import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { unwrap } from "../api/client.ts";
import { reading } from "../api/reading.ts";
import { useApp, useCurrentMe } from "../app-context.tsx";
import { AxisLabels } from "../components/issue-trace.tsx";
import { List, ListHead, ListRow } from "../components/list.tsx";
import {
  CallToAction,
  Columns,
  Empty,
  Figures,
  First,
  INSET,
  LoadFailed,
  Loading,
  PageHeader,
  Section,
} from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { Field, Input } from "../components/ui/input.tsx";
import { cn } from "../lib/utils.ts";
import { formatDayTitle, formatEuros, formatNumber } from "../locale.ts";
import { ModelList } from "./catalog-decide.tsx";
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
  subscriptionsTotal,
  todayIso,
} from "./period-close-model.ts";
import { fetchReport } from "./report-model.ts";

const PERIODS = ["periods"] as const;

const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/**
 * Cierre de mes (D50, visual-direction § Cierre de mes): el momento en que todo el mes pasa a ser
 * definitivo. Lo que bloquea y los días de cada persona y, al lado, cerrar, lo que cuesta el mes y
 * los meses ya cerrados.
 */
export function PeriodCloseScreen() {
  const { api } = useApp();
  const context = formatDayTitle(todayIso());
  const periods = useQuery({
    queryKey: PERIODS,
    queryFn: async () => unwrap(await api.GET("/v1/periods")).items,
  });
  // El mes elegido se queda al cerrar o reabrir (la página no salta a otro mes).
  const [chosen, setChosen] = useState<string | null>(null);
  const { data: months, failed } = reading(periods);
  const period = chosen ?? (months ? pickPeriod(months) : null);
  if (months && period) {
    return (
      <PeriodView
        key={period}
        period={period}
        periods={months}
        context={context}
        onChoose={setChosen}
      />
    );
  }
  return (
    <>
      <PageHeader
        context={context}
        title={failed ? "Cierre de mes" : months ? "Aún no hay ningún mes que cerrar" : null}
      />
      <Section title="Meses">
        {failed ? (
          <LoadFailed what="los meses" onRetry={() => void periods.refetch()} />
        ) : months ? (
          <Empty message="Se cierra el mes anterior cuando acaba." />
        ) : (
          <Loading />
        )}
      </Section>
    </>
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

  const { data: c, failed } = reading(checklist);
  if (!c) {
    return (
      <>
        <PageHeader context={props.context} title={failed ? "Cierre de mes" : null} />
        <Section title="Cierre">
          {failed ? (
            <LoadFailed what="los datos del cierre" onRetry={() => void checklist.refetch()} />
          ) : (
            <Loading />
          )}
        </Section>
      </>
    );
  }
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

  return (
    <>
      <PageHeader context={props.context} title={headline.title} lead={headline.lead} />
      <Columns
        aside={
          <>
            <First>
              {closed ? (
                reopenable ? (
                  <ReopenSection
                    period={period}
                    onDone={async () => {
                      setJustClosed(false);
                      await refresh();
                    }}
                  />
                ) : null
              ) : (
                <Section title={`Cerrar ${month}`}>
                  <CallToAction
                    action={
                      preview ? (
                        <>
                          <Button variant="primary" disabled={close.isPending} onClick={onClose}>
                            Cerrar así
                          </Button>
                          <Button disabled={close.isPending} onClick={() => setArmed(false)}>
                            Esperar
                          </Button>
                        </>
                      ) : (
                        <Button
                          variant="primary"
                          disabled={!canClose(c) || close.isPending}
                          onClick={onClose}
                        >
                          Cerrar {month}
                        </Button>
                      )
                    }
                  >
                    <p className="text-graphite">{closeNote(c, preview)}</p>
                  </CallToAction>
                  {close.error ? (
                    <p role="alert" className="type-caption mt-2 text-red-pencil">
                      {problemText(close.error, "No se pudo cerrar. Prueba otra vez.")}
                    </p>
                  ) : null}
                </Section>
              )}
            </First>
            <CostSection checklist={c} />
            <HistorySection periods={props.periods} me={me.name} today={today} />
          </>
        }
      >
        <ModelsSection checklist={c} />
        <UnvaluedSection checklist={c} />
        {closed ? <ReportsSection period={period} /> : null}
        <DaysSection
          checklist={c}
          calendar={calendar.data?.days ?? []}
          today={today}
          preview={preview}
          animate={justClosed}
        />
      </Columns>
    </>
  );
}

/** Reabrir el último mes cerrado: pide un motivo, que queda en el historial. */
function ReopenSection(props: { period: string; onDone: () => Promise<void> }) {
  const { api } = useApp();
  const id = useId();
  const month = periodMonthName(props.period);
  const [asking, setAsking] = useState(false);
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
    <Section title={`Reabrir ${month}`}>
      {asking ? (
        <form aria-label="Reabrir el mes" onSubmit={submit} className="flex flex-col gap-3">
          <Field
            label="Por qué"
            htmlFor={id}
            hint="Queda en el historial."
            error={
              reopen.error
                ? problemText(reopen.error, "No se pudo reabrir. Prueba otra vez.")
                : null
            }
          >
            <Input
              id={id}
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Faltaban días de Diego"
            />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" disabled={!reason.trim() || reopen.isPending}>
              Reabrir
            </Button>
            <Button variant="ghost" onClick={() => setAsking(false)}>
              Cancelar
            </Button>
          </div>
        </form>
      ) : (
        <Button className="w-full" onClick={() => setAsking(true)}>
          Reabrir {month}
        </Button>
      )}
    </Section>
  );
}

/**
 * Modelos sin decidir del mes (bloquean, D192): la misma lista que en Catálogo. Lo
 * decidido en esta visita se queda en su sitio, subrayado.
 */
function ModelsSection(props: { checklist: PeriodChecklist }) {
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
  const { data: known, failed } = reading(aliases);
  const ids = new Set([...pending, ...decided.keys()]);
  if (ids.size === 0) return null;
  const rows = [...ids]
    .map((id) => decided.get(id) ?? known?.find((a) => a.id === id))
    .filter((a): a is ModelAlias => !!a);
  const open = pending.filter((id) => !decided.has(id)).length;
  const title =
    open === 0
      ? "Modelos decididos"
      : `${open} ${open === 1 ? "modelo sin decidir" : "modelos sin decidir"}`;
  return failed ? (
    <Section title={title}>
      <LoadFailed what="los modelos" onRetry={() => void aliases.refetch()} />
    </Section>
  ) : (
    <ModelList
      title={title}
      rows={rows}
      onDecided={(next) => {
        setDecided((m) => new Map(m).set(next.id, next));
        void queryClient.invalidateQueries({ queryKey: PERIODS });
      }}
    />
  );
}

/** Usos sin valorar por otros motivos que un modelo (bloquean, D192); el detalle está en Salud. */
function UnvaluedSection(props: { checklist: PeriodChecklist }) {
  const c = props.checklist;
  const total = blockers(c).unvalued;
  if (c.status === "closed" || total === 0) return null;
  const reasons = Object.entries(c.unvalued.byReason).filter(
    ([reason, n]) => n > 0 && (c.undecidedModels.length === 0 || reason !== "model_pending"),
  );
  return (
    <Section
      flush
      title={`${formatNumber(total)} ${total === 1 ? "uso sin valorar" : "usos sin valorar"}`}
      aside={
        <Link to="/health" className="link">
          Ver en Salud
        </Link>
      }
    >
      <List label="Usos sin valorar" columns="minmax(0, 1fr) max-content" mobile="1fr max-content">
        {reasons.map(([reason, n]) => (
          <ListRow key={reason}>
            <span>{capital(REASONS[reason]?.[0] ?? reason)}</span>
            <span className="num">{formatNumber(n)}</span>
          </ListRow>
        ))}
      </List>
    </Section>
  );
}

const CELL: Record<CellKind, string> = {
  confirmed: "bg-ink",
  unconfirmed: "hatch-fine",
  hollow: "shadow-[inset_0_0_0_1.5px_var(--ink)]",
  idle: "bg-track",
  blank: "",
};

const LEGEND: Partial<Record<CellKind, string>> = {
  confirmed: "confirmado",
  unconfirmed: "sin confirmar",
  hollow: "se cierra sin confirmar",
  idle: "sin uso",
};

/** Días confirmados por persona (D50): no bloquean; el manager no confirma por nadie. */
function DaysSection(props: {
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
  const labels = axisDays(c.period, props.calendar, props.today).flatMap((d) =>
    d.today
      ? [{ index: d.day - 1, text: "hoy", today: true }]
      : d.label.startsWith("lun")
        ? [{ index: d.day - 1, text: String(d.day), today: false }]
        : [],
  );
  const kinds = new Set(rows.flatMap((r) => r.cells.map((x) => x.kind)));
  return (
    <Section
      flush
      id="days"
      title="Días por persona"
      aside={Object.entries(LEGEND).flatMap(([kind, label]) =>
        kinds.has(kind as CellKind)
          ? [
              <span key={kind} className="flex items-center gap-1.5">
                <span aria-hidden className={cn("size-3 rounded-[2px]", CELL[kind as CellKind])} />
                {label}
              </span>,
            ]
          : [],
      )}
    >
      {rows.length === 0 ? (
        <p className={cn(INSET, "pb-5 text-graphite")}>
          Nadie ha usado IA en {periodMonthName(c.period)}.
        </p>
      ) : (
        <List
          label="Días por persona"
          columns="minmax(0, 1fr) minmax(0, 2fr) max-content"
          mobile="minmax(0, 1fr) max-content"
        >
          <ListHead>
            <span>Persona</span>
            <AxisLabels labels={labels} days={31} />
            <span className="num">Días</span>
          </ListHead>
          {rows.map((r, i) => (
            <PersonLine key={r.key} row={r} index={i} animate={props.animate} />
          ))}
        </List>
      )}
    </Section>
  );
}

function PersonLine(props: { row: PersonRow; index: number; animate: boolean }) {
  const { row } = props;
  return (
    <ListRow selected={row.selected} className="items-center py-2.5">
      <span className="min-w-0">
        <span className="block truncate" title={row.name}>
          {row.name}
        </span>
        {row.notes.length > 0 ? (
          <span
            title={row.notes.map((n) => n.text).join(" ")}
            className="type-caption block truncate text-graphite"
          >
            {row.notes.map((n) => (
              <span
                key={n.text}
                className={
                  n.tone === "red" ? "text-red-pencil" : n.tone === "ink" ? "text-ink" : undefined
                }
              >
                {n.text}{" "}
              </span>
            ))}
          </span>
        ) : null}
      </span>
      <span
        role="img"
        className="grid grid-cols-31 gap-0.5 @max-xl:order-1 @max-xl:col-span-full"
        aria-label={`${row.name}: ${row.count} confirmados`}
      >
        {row.cells.map((cell) => (
          <span
            key={cell.day}
            className={cn("pen block h-5 rounded-[2px]", CELL[cell.kind])}
            style={
              props.animate
                ? { transitionDelay: `${Math.min((props.index * 31 + cell.day) * 6, 1200)}ms` }
                : undefined
            }
          />
        ))}
      </span>
      <span className="num text-graphite">{row.count.replace(/ días?$/, "")}</span>
    </ListRow>
  );
}

/** Lo que cuesta el mes por suscripción, con los ajustes y los usos sin precio (D55, D103). */
function CostSection(props: { checklist: PeriodChecklist }) {
  const c = props.checklist;
  const rows = subscriptionRows(c);
  return (
    <Section title={`Coste de ${periodMonthName(c.period)}`}>
      {rows.length === 0 ? (
        <Empty message="Sin uso de IA valorado." />
      ) : (
        <>
          <p className="type-figure tabular-nums">{formatEuros(subscriptionsTotal(c))}</p>
          <Figures
            label="Total por suscripción"
            rows={rows.map((r) => ({
              key: r.key,
              name: r.name,
              under: `${r.meta}, ${r.usd}${r.note ? `. ${r.note}` : ""}`,
              value: r.eur,
            }))}
          />
        </>
      )}
    </Section>
  );
}

/** «Informes de <mes>»: uno por cliente con uso en el mes, listo para preparar (D49). */
function ReportsSection(props: { period: string }) {
  const { api } = useApp();
  const clients = useClients();
  const { data, failed } = reading(clients);
  const list = (data ?? []).filter((c) => !c.archived);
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
  // Un informe que no se pudo leer no es un cliente sin uso: se dice, junto a los que sí (D220).
  const unread = reports.filter((r) => reading(r).failed);
  const loading = clients.isPending || reports.some((r) => r.isPending);
  const message = (children: ReactNode) => <div className={cn(INSET, "pb-5")}>{children}</div>;
  return (
    <Section flush title={`Informes de ${month}`}>
      {failed ? (
        message(<LoadFailed what="los clientes" onRetry={() => void clients.refetch()} />)
      ) : loading ? (
        message(<Loading />)
      ) : ready.length === 0 && unread.length === 0 ? (
        message(<Empty message={`Ningún cliente tuvo uso de IA en ${month}.`} />)
      ) : ready.length > 0 ? (
        <List
          label={`Informes de ${month}`}
          columns="minmax(0, 1fr) max-content"
          mobile="minmax(0, 1fr) max-content"
        >
          {ready.map(({ client, report }) => (
            <ListRow key={client.id} interactive>
              <Link
                to="/reports"
                search={{ client: client.id, period: props.period }}
                className="link after:absolute after:inset-0"
              >
                {client.name}
              </Link>
              <span className="num">{report ? formatEuros(report.totals.costEur) : ""}</span>
            </ListRow>
          ))}
        </List>
      ) : null}
      {!loading && unread.length > 0 ? (
        <div className={cn(INSET, "pb-5", ready.length > 0 && "pt-4")}>
          <LoadFailed
            what={ready.length > 0 ? "los demás informes" : `los informes de ${month}`}
            onRetry={() => {
              for (const report of unread) void report.refetch();
            }}
          />
        </div>
      ) : null}
    </Section>
  );
}

/** Meses cerrados: quién los cerró, la reapertura con su motivo y sus informes. */
function HistorySection(props: { periods: readonly PeriodSummary[]; me: string; today: string }) {
  const rows = historyRows(props.periods, props.me, props.today);
  if (rows.length === 0) return null;
  return (
    <Section title="Meses cerrados">
      <Figures
        label="Meses cerrados"
        rows={rows.map((r) => ({
          key: r.period,
          name: r.month,
          under: r.what,
          value: r.reports ? (
            <Link to="/reports" search={{ period: r.period }} className="link">
              Informes
            </Link>
          ) : null,
        }))}
      />
    </Section>
  );
}
