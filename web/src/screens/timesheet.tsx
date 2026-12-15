import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ApiError, unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { AssignPicker } from "../components/assign-picker.tsx";
import { EmptyState, LoadFailed, PageHeader, Sheet } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { cn } from "../lib/utils.ts";
import {
  addIsoDays,
  formatDayTitle,
  formatEuros,
  formatMinutes,
  formatWeek,
  type IsoDay,
  isoDay,
  madridDate,
  mondayOf,
  monthName,
  parseIsoDay,
  weekdayName,
} from "../locale.ts";
import { problemText } from "./catalog-queries.ts";
import { RedmineKeyForm, useRedmineKey } from "./redmine-key.tsx";
import {
  CONFIRM_LABEL,
  canConfirm,
  chargeCodeTitle,
  chargeCodeWarning,
  confirmedNote,
  type DaySummary,
  dayHeadline,
  dayStatus,
  defaultDay,
  type Group,
  groupDetail,
  groupLabel,
  hasManual,
  type KeyState,
  type Line,
  lateNote,
  lineExportNote,
  lineOrigins,
  type MonthCell,
  monthCells,
  monthNote,
  monthRange,
  STEP,
  type TargetOption,
  type TimesheetDay,
  tabMark,
  weekTabs,
  workdayNote,
} from "./timesheet-model.ts";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Columnas de la hoja del día: proyecto | tarea | horas | coste (cada fila es su rejilla). */
const ROW = "grid grid-cols-[minmax(0,1.1fr)_minmax(0,2fr)_152px_96px] @max-[760px]:grid-cols-1";

/** `?day=` de la ruta (lo validan el router y la API). */
export const timesheetSearch = (search: Record<string, unknown>): { day?: string } =>
  typeof search.day === "string" && DAY_RE.test(search.day) ? { day: search.day } : {};

const useDays = (from: IsoDay, to: IsoDay) => {
  const { api } = useApp();
  return useQuery({
    queryKey: ["timesheets", from, to],
    queryFn: async () =>
      unwrap(await api.GET("/v1/me/timesheets", { params: { query: { from, to } } })).days,
  });
};

/**
 * Horas (D62, visual-direction § Horas): la revisión diaria. Pestañas de la semana, la hoja del día
 * (una línea por tarea, «Sin tarea» agrupado con su asignación, aviso de jornada y confirmar) y la
 * tira del mes. Atajos: `j`/`k` para moverse, `+`/`−` 15 min, `⌘↵` confirmar.
 */
export function TimesheetScreen() {
  const search = timesheetSearch(useSearch({ strict: false }));
  const navigate = useNavigate();
  const today = isoDay(madridDate(new Date()));
  const thisWeek = useDays(mondayOf(today), addIsoDays(mondayOf(today), 6));
  // Sin `?day`: el día pasado sin confirmar más antiguo de esta semana, o hoy.
  const selected = search.day ?? (thisWeek.data ? defaultDay(today, thisWeek.data) : null);
  if (!selected) {
    return <PageHeader context="Horas" title={formatDayTitle(today)} lead="Cargando el día…" />;
  }
  const go = (day: IsoDay) => void navigate({ to: "/timesheet", search: { day }, replace: false });
  return <TimesheetWeek day={selected} today={today} onSelect={go} />;
}

function TimesheetWeek(props: { day: IsoDay; today: IsoDay; onSelect: (day: IsoDay) => void }) {
  const { day, today } = props;
  const monday = mondayOf(day);
  const week = useDays(monday, addIsoDays(monday, 6));
  const month = monthRange(day);
  const monthDays = useDays(month.from, month.to);
  const key = useRedmineKey();
  const tabs = weekTabs(monday, week.data ?? []);
  const summaries = new Map((week.data ?? []).map((d) => [d.day, d]));
  const friday = parseIsoDay(addIsoDays(monday, 4));
  const pendingSend = (monthDays.data ?? []).some(
    (d) => d.status === "confirmed" && d.export === "pending",
  );

  return (
    <>
      <DayView
        day={day}
        today={today}
        keyState={key.state}
        context={`Horas, ${formatWeek({ monday: parseIsoDay(monday), friday }).replace("Semana", "semana")}`}
        tabs={
          <div role="tablist" aria-label="Días de la semana" className="flex flex-wrap">
            {tabs.map((d) => (
              <DayTab
                key={d}
                day={d}
                summary={summaries.get(d)}
                today={today}
                selected={d === day}
                onSelect={() => props.onSelect(d)}
              />
            ))}
          </div>
        }
      />
      {key.state === "missing" || key.state === "invalid" ? (
        <div className="mt-6">
          <Sheet title="Tu clave de Redmine">
            <p className="type-title font-normal">Forge no puede enviar tus horas a Redmine.</p>
            <p className="mt-1 mb-4 text-graphite">
              {key.state === "invalid"
                ? "Redmine ya no acepta tu clave. Pega la nueva: las horas pendientes se enviarán solas."
                : `Falta tu clave. Los días se confirman igual${pendingSend ? " y hay horas esperando" : ""}: se enviarán solas al guardarla.`}
            </p>
            <RedmineKeyForm />
          </Sheet>
        </div>
      ) : null}
      <div className="mt-6">
        <MonthSheet
          day={day}
          today={today}
          days={monthDays.data}
          failed={!!monthDays.error}
          onRetry={() => void monthDays.refetch()}
          onSelect={props.onSelect}
        />
      </div>
    </>
  );
}

function DayTab(props: {
  day: IsoDay;
  summary: DaySummary | undefined;
  today: IsoDay;
  selected: boolean;
  onSelect: () => void;
}) {
  const { day, summary, today, selected } = props;
  const mark = tabMark(summary, today);
  const n = parseIsoDay(day).day;
  const name = weekdayName(day);
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      aria-label={`${name} ${n}${mark ? `, ${mark.text === "✓" ? "confirmado" : mark.text}` : ""}`}
      onClick={props.onSelect}
      className={cn(
        "flex h-11 cursor-pointer items-center gap-1.5 rounded-t-md px-4 whitespace-nowrap @max-[760px]:px-3",
        selected
          ? "bg-sheet font-strong shadow-[inset_0_3px_0_var(--highlighter)]"
          : "text-graphite",
      )}
    >
      <span className="@max-[760px]:hidden">{name.slice(0, 3)}</span>
      <span className={day === today ? "highlight-label text-ink" : undefined}>{n}</span>
      {mark ? (
        <span
          className={cn("type-caption font-normal", mark.pending ? "pencil-red" : "text-graphite")}
        >
          <span className="@max-[760px]:hidden">{mark.text}</span>
          <span className="hidden @max-[760px]:inline">{mark.short}</span>
        </span>
      ) : null}
    </button>
  );
}

/** Tras cambiar un día: sus listas, el contador del menú y Tu trabajo. */
const refreshAfterChange = (queryClient: ReturnType<typeof useQueryClient>) =>
  Promise.all(
    [["timesheets"], ["me"], ["dashboards", "home"]].map((queryKey) =>
      queryClient.invalidateQueries({ queryKey }),
    ),
  );

/** Espera antes de guardar los minutos editados con − / +: una sola petición por ráfaga. */
const SAVE_MINUTES_MS = 600;

function DayView(props: {
  day: IsoDay;
  today: IsoDay;
  keyState: KeyState;
  context: string;
  tabs: ReactNode;
}) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const dayKey = ["timesheet-day", props.day] as const;
  const query = useQuery({
    queryKey: dayKey,
    queryFn: async () =>
      unwrap(await api.GET("/v1/me/timesheets/{date}", { params: { path: { date: props.day } } })),
  });
  const data = query.data;
  const [drafts, setDrafts] = useState<ReadonlyMap<string, number>>(new Map());
  const [row, setRow] = useState(0);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [justConfirmed, setJustConfirmed] = useState(false);

  // Al cambiar de día se olvidan los borradores, la fila y los avisos.
  // biome-ignore lint/correctness/useExhaustiveDependencies: se reinicia solo al cambiar de día.
  useEffect(() => {
    setDrafts(new Map());
    setRow(0);
    setNotice(null);
    setJustConfirmed(false);
  }, [props.day]);

  const put = (next: TimesheetDay) => queryClient.setQueryData(dayKey, next);

  /** Un 409 (el día cambió, D154): se recarga y se dice por qué. */
  const onFailure = async (error: unknown, fallback: string) => {
    if (error instanceof ApiError && error.status === 409) {
      setDrafts(new Map());
      await query.refetch();
    }
    setNotice({ text: problemText(error, fallback), error: true });
  };

  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;

  /** Guarda los minutos editados, uno tras otro con la versión que devuelve cada respuesta. */
  const saveMinutes = useMutation({
    mutationFn: async () => {
      let current = queryClient.getQueryData<TimesheetDay>(dayKey);
      for (const [lineId, minutes] of draftsRef.current) {
        if (!current) break;
        const line = current.lines.find((l) => l.id === lineId);
        if (!line || line.minutes === minutes) continue;
        current = unwrap(
          await api.PATCH("/v1/me/timesheets/{date}/lines/{lineId}", {
            params: { path: { date: props.day, lineId } },
            body: { version: current.version, minutes },
          }),
        );
        put(current);
      }
      return current;
    },
    onSuccess: () => {
      setDrafts(new Map());
      void refreshAfterChange(queryClient);
    },
    onError: (error) => onFailure(error, "No se pudieron guardar las horas."),
  });

  // `mutate` es estable: el temporizador solo se reinicia al cambiar los borradores.
  const commitMinutes = saveMinutes.mutate;
  useEffect(() => {
    if (drafts.size === 0) return;
    const timer = setTimeout(() => commitMinutes(), SAVE_MINUTES_MS);
    return () => clearTimeout(timer);
  }, [drafts, commitMinutes]);

  const assign = useMutation({
    mutationFn: async (input: {
      usageEventIds?: string[];
      groupKey?: string;
      option: TargetOption;
    }) => {
      const what = input.groupKey
        ? { groupKey: input.groupKey }
        : { usageEventIds: input.usageEventIds ?? [] };
      return unwrap(
        await api.POST("/v1/me/timesheets/{date}/assign", {
          params: { path: { date: props.day } },
          body: { ...what, ...input.option.target },
        }),
      );
    },
    onSuccess: (next, input) => {
      put(next);
      setNotice({
        text: input.option.warning
          ? `Asignado a ${input.option.title}, pero sigue «Sin tarea»: ${input.option.warning}.`
          : `Asignado a ${input.option.title}.`,
        error: !!input.option.warning,
      });
      void refreshAfterChange(queryClient);
    },
    onError: (error) => onFailure(error, "No se pudo asignar."),
  });

  const undo = useMutation({
    mutationFn: async (lineId: string) =>
      unwrap(
        await api.DELETE("/v1/me/timesheets/{date}/assign", {
          params: { path: { date: props.day } },
          body: { lineId },
        }),
      ),
    onSuccess: (next) => {
      put(next);
      setNotice({
        text: "Asignación deshecha: los usos vuelven a su rama o a «Sin tarea».",
        error: false,
      });
      void refreshAfterChange(queryClient);
    },
    onError: (error) => onFailure(error, "No se pudo deshacer."),
  });

  const confirm = useMutation({
    mutationFn: async () => {
      const saved = drafts.size > 0 ? await saveMinutes.mutateAsync() : undefined;
      const version = (saved ?? queryClient.getQueryData<TimesheetDay>(dayKey))?.version ?? "";
      return unwrap(
        await api.POST("/v1/me/timesheets/{date}/confirm", {
          params: { path: { date: props.day } },
          body: { version },
        }),
      );
    },
    onSuccess: (next) => {
      put(next);
      setJustConfirmed(true);
      setNotice({ text: `Día confirmado. ${confirmedNote(next, props.keyState)}`, error: false });
      void refreshAfterChange(queryClient);
      void queryClient.invalidateQueries({ queryKey: ["redmine-key"] });
    },
    onError: (error) => onFailure(error, "No se pudo confirmar el día."),
  });

  const reopen = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.POST("/v1/me/timesheets/{date}/reopen", {
          params: { path: { date: props.day } },
        }),
      ),
    onSuccess: (next) => {
      put(next);
      setJustConfirmed(false);
      setNotice({
        text: "Día reabierto. Lo enviado sigue en Redmine hasta que vuelvas a confirmar.",
        error: false,
      });
      void refreshAfterChange(queryClient);
    },
    onError: (error) => onFailure(error, "No se pudo reabrir el día."),
  });

  const minutesOf = (line: Line) => drafts.get(line.id) ?? line.minutes;
  const editable = !!data && data.status === "open" && !data.periodClosed;
  const adjust = (line: Line | undefined, delta: number) => {
    if (!line || !editable) return;
    setNotice(null);
    setDrafts((m) => new Map(m).set(line.id, Math.max(0, Math.min(1440, minutesOf(line) + delta))));
  };
  const confirmable = !!data && canConfirm(data) && !confirm.isPending;

  // Atajos de teclado (visual-direction § Horas), fuera de campos de texto y del selector.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          "input, textarea, select, [role=dialog], [data-radix-popper-content-wrapper]",
        )
      )
        return;
      const lines = data?.lines ?? [];
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        if (confirmable) confirm.mutate();
      } else if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      } else if (e.key === "j") {
        setRow((r) => Math.min(lines.length - 1, r + 1));
      } else if (e.key === "k") {
        setRow((r) => Math.max(0, r - 1));
      } else if (e.key === "+" || e.key === "=") {
        adjust(lines[row], STEP);
      } else if (e.key === "-" || e.key === "−") {
        adjust(lines[row], -STEP);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const header = (lead: string) => (
    <PageHeader context={props.context} title={formatDayTitle(props.day)} lead={lead} />
  );

  if (query.error) {
    return (
      <>
        {header("No se pudo cargar el día.")}
        {props.tabs}
        <Sheet title="El día">
          <LoadFailed what="las horas del día" onRetry={() => void query.refetch()} />
        </Sheet>
      </>
    );
  }
  if (!data) {
    return (
      <>
        {header("Cargando…")}
        {props.tabs}
        <Sheet title="El día">
          <p className="text-graphite">Cargando…</p>
        </Sheet>
      </>
    );
  }

  const total = data.lines.reduce((s, l) => s + minutesOf(l), 0);
  const cost = [
    ...data.lines.map((l) => l.costEur ?? "0"),
    ...data.unassigned.groups.map((g) => g.costEur),
  ]
    .reduce((s, c) => s + Number(c), 0)
    .toFixed(6);
  const confirmed = data.status === "confirmed";
  const groups = data.unassigned.groups;
  const late = lateNote(data);
  const busy = assign.isPending || undo.isPending || confirm.isPending || reopen.isPending;

  return (
    <>
      {header(dayStatus(data, props.keyState))}
      {props.tabs}
      <Sheet
        title={dayHeadline(data, total)}
        aside={data.uses > 0 ? `${formatEuros(cost)} en IA` : undefined}
      >
        {data.uses === 0 ? (
          <EmptyState
            message={
              props.day > props.today ? "Este día aún no ha llegado." : "No hay uso de IA este día."
            }
            why={
              props.day > props.today
                ? "Lo que hagas ese día aparecerá aquí para confirmarlo al acabar."
                : "Si usaste IA y no aparece, revisa tus dispositivos en Ajustes."
            }
          />
        ) : (
          <ul aria-label="Horas del día" className="flex flex-col">
            <li
              aria-hidden
              className={cn(
                ROW,
                "type-caption border-b border-ink pb-2 text-graphite @max-[760px]:hidden",
              )}
            >
              <span>Proyecto</span>
              <span>Tarea</span>
              <span className="num">Horas</span>
              <span className="num">Coste IA</span>
            </li>
            {data.lines.map((line, i) => (
              <LineRow
                key={line.id}
                line={line}
                index={i}
                minutes={minutesOf(line)}
                editable={editable}
                confirmed={confirmed}
                animate={justConfirmed}
                selected={editable && i === row}
                keyState={props.keyState}
                last={i === data.lines.length - 1 && groups.length === 0}
                onSelect={() => setRow(i)}
                onAdjust={(delta) => adjust(line, delta)}
                onUndo={hasManual(line) && editable ? () => undo.mutate(line.id) : undefined}
                busy={busy}
              />
            ))}
            {groups.length > 0 ? (
              <UnassignedRows
                groups={groups}
                editable={editable}
                busy={busy}
                assigning={assign.isPending}
                onAssign={(group, option) => assign.mutate({ groupKey: group.key, option })}
                onAssignAll={(option) =>
                  assign.mutate({ usageEventIds: groups.flatMap((g) => g.usageEventIds), option })
                }
              />
            ) : null}
          </ul>
        )}
        {data.uses > 0 ? (
          <div className="mt-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <p className="min-w-0 flex-[1_1_320px] text-graphite">
              {confirmed ? confirmedNote(data, props.keyState) : workdayNote(data, total)}
            </p>
            {confirmed ? (
              data.periodClosed ? null : (
                <Button
                  size="lg"
                  className="flex-none"
                  disabled={busy}
                  onClick={() => reopen.mutate()}
                >
                  Reabrir día
                </Button>
              )
            ) : data.periodClosed ? null : (
              <Button
                size="lg"
                variant="primary"
                className="flex-none"
                disabled={!confirmable || busy}
                onClick={() => confirm.mutate()}
                title="⌘↵"
              >
                {confirm.isPending ? "Confirmando…" : CONFIRM_LABEL}
              </Button>
            )}
          </div>
        ) : null}
        {late ? <p className="mt-3 text-graphite">{late}</p> : null}
        <div role="status" aria-live="polite">
          {notice ? (
            <p
              className={cn(
                "mt-4 rounded-sm px-3 py-2",
                notice.error
                  ? "pencil-red shadow-[inset_0_0_0_1px_var(--red-pencil)]"
                  : "bg-highlighter-soft",
              )}
            >
              {notice.text}
            </p>
          ) : null}
        </div>
      </Sheet>
    </>
  );
}

function LineRow(props: {
  line: Line;
  index: number;
  minutes: number;
  editable: boolean;
  confirmed: boolean;
  animate: boolean;
  selected: boolean;
  keyState: KeyState;
  last: boolean;
  onSelect: () => void;
  onAdjust: (delta: number) => void;
  onUndo: (() => void) | undefined;
  busy: boolean;
}) {
  const { line } = props;
  const code = line.chargeCode;
  const exportNote = props.confirmed ? lineExportNote(line.export) : null;
  const rejected = line.export?.status === "failed";
  const pen = props.confirmed ? "ink" : "pencil";
  const delay = (n: number) => ({
    transitionDelay: props.animate ? `${props.index * 110 + n * 90}ms` : "0ms",
  });
  const cell = "py-3 pr-4 @max-[760px]:pr-0";
  return (
    <li
      className={cn(ROW, !props.last && "border-b border-rule", props.selected && "bg-hover-veil")}
      onFocusCapture={props.onSelect}
    >
      <span className={cn(cell, "flex flex-col @max-[760px]:pb-0")}>
        <span className="truncate">{code?.projectName ?? "Tarea sin datos"}</span>
        <span className="type-caption truncate text-graphite">{code?.clientName}</span>
      </span>
      <span className={cn(cell, "flex min-w-0 flex-col @max-[760px]:py-0")}>
        <span className={cn("pen", pen)} style={delay(0)}>
          {code ? chargeCodeTitle(code) : "Tarea desconocida"}
        </span>
        <span className="type-caption text-graphite">
          {lineOrigins(line)}
          {props.onUndo ? (
            <>
              {" "}
              <Button
                variant="link"
                className="type-caption"
                disabled={props.busy}
                onClick={props.onUndo}
              >
                Deshacer
              </Button>
            </>
          ) : null}
        </span>
        {exportNote ? (
          <span className={cn("type-caption", rejected ? "pencil-red" : "text-graphite")}>
            {exportNote}
          </span>
        ) : null}
      </span>
      <span
        className={cn(
          cell,
          "flex items-center justify-end gap-0.5 @max-[760px]:justify-start @max-[760px]:py-1",
        )}
      >
        {props.editable ? (
          <IconButton label="Quitar 15 minutos" onClick={() => props.onAdjust(-STEP)}>
            −
          </IconButton>
        ) : null}
        <span
          className={cn(
            "pen num min-w-14 text-center font-strong",
            pen,
            line.minutesFinal !== null && "underline decoration-rule underline-offset-4",
          )}
          style={delay(1)}
          title={
            line.minutesFinal !== null
              ? `Sugeridas: ${formatMinutes(line.minutesSuggested)}`
              : undefined
          }
        >
          {formatMinutes(props.minutes)}
        </span>
        {props.editable ? (
          <IconButton label="Añadir 15 minutos" onClick={() => props.onAdjust(STEP)}>
            +
          </IconButton>
        ) : null}
      </span>
      <span className={cn(cell, "num @max-[760px]:text-left")}>
        <span className={cn("pen", pen)} style={delay(2)}>
          {line.costEur ? formatEuros(line.costEur) : "—"}
        </span>
      </span>
    </li>
  );
}

function IconButton(props: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={props.label}
      onClick={props.onClick}
      className="h-8 w-8 cursor-pointer rounded-md text-graphite hover:bg-hover-veil"
    >
      {props.children}
    </button>
  );
}

function UnassignedRows(props: {
  groups: readonly Group[];
  editable: boolean;
  busy: boolean;
  assigning: boolean;
  onAssign: (group: Group, option: TargetOption) => void;
  onAssignAll: (option: TargetOption) => void;
}) {
  const { groups } = props;
  return (
    <>
      <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-ink pt-5 pb-2">
        <span className="flex flex-wrap items-baseline gap-x-3">
          <span className="pencil-red font-strong">Sin tarea</span>
          <span className="type-caption text-graphite">
            {props.editable
              ? "Asígnalos a una tarea o issue para poder confirmar el día."
              : "Usos sin tarea en un mes cerrado: quedan «Sin imputar»."}
          </span>
        </span>
        {props.editable && groups.length > 1 ? (
          <span className="w-[280px] @max-[760px]:w-full">
            <AssignPicker
              label="Asignar todo a…"
              ariaLabel={`Asignar los ${groups.length} grupos sin tarea a una tarea o issue`}
              busy={props.assigning}
              disabled={props.busy}
              onPick={props.onAssignAll}
            />
          </span>
        ) : null}
      </li>
      {groups.map((g, i) => {
        const last = i === groups.length - 1;
        const cell = "py-3 pr-4 @max-[760px]:pr-0";
        return (
          <li key={g.key} className={cn(ROW, !last && "border-b border-rule")}>
            <span className={cn(cell, "flex min-w-0 flex-col @max-[760px]:pb-0")}>
              <span className="mono truncate">{groupLabel(g)}</span>
              <span className="type-caption text-graphite">{groupDetail(g)}</span>
            </span>
            <span className={cn(cell, "flex min-w-0 flex-col gap-1 @max-[760px]:py-1")}>
              {props.editable ? (
                <AssignPicker
                  label="Asignar a una tarea o issue…"
                  ariaLabel={`Asignar ${groupLabel(g)} a una tarea o issue`}
                  busy={false}
                  disabled={props.busy}
                  onPick={(option) => props.onAssign(g, option)}
                />
              ) : null}
              {g.workItems.map((w) => (
                <span key={w.id} className="type-caption pencil-red">
                  Sin tarea: {chargeCodeWarning(w)}.
                </span>
              ))}
            </span>
            <span className={cn(cell, "@max-[760px]:hidden")} />
            <span className={cn(cell, "num @max-[760px]:text-left")}>
              <span className="pencil-red">{formatEuros(g.costEur)}</span>
            </span>
          </li>
        );
      })}
    </>
  );
}

function MonthSheet(props: {
  day: IsoDay;
  today: IsoDay;
  days: readonly DaySummary[] | undefined;
  failed: boolean;
  onRetry: () => void;
  onSelect: (day: IsoDay) => void;
}) {
  const month = monthName(parseIsoDay(props.day).month);
  const title = `${month.charAt(0).toUpperCase()}${month.slice(1)}`;
  if (props.failed) {
    return (
      <Sheet title={title}>
        <LoadFailed what="los días del mes" onRetry={props.onRetry} />
      </Sheet>
    );
  }
  if (!props.days) {
    return (
      <Sheet title={title}>
        <p className="text-graphite">Cargando…</p>
      </Sheet>
    );
  }
  const cells = monthCells(props.days, props.today);
  const columns = { gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` };
  return (
    <Sheet title={title} aside={monthNote(props.days, props.today)}>
      <div className="grid gap-1" style={columns}>
        {cells.map((cell) => (
          <div key={cell.day} className="flex flex-col items-center gap-1">
            <button
              type="button"
              aria-label={cell.label}
              aria-current={cell.day === props.day ? "date" : undefined}
              disabled={cell.kind === "future" || cell.kind === "off"}
              onClick={() => props.onSelect(cell.day)}
              className={cn(
                "pen h-7 w-full cursor-pointer rounded-sm disabled:cursor-default",
                MONTH_CELL[cell.kind],
              )}
            />
            <span
              className={cn(
                "type-day-number rounded-sm px-0.5",
                cell.day === props.day
                  ? "bg-highlighter text-ink"
                  : "text-graphite @max-[760px]:invisible",
              )}
            >
              {cell.n}
            </span>
          </div>
        ))}
      </div>
    </Sheet>
  );
}

const MONTH_CELL: Record<MonthCell["kind"], string> = {
  confirmed: "bg-ink",
  failed: "bg-ink shadow-[inset_0_-3px_0_var(--red-pencil)]",
  pending: "bg-transparent shadow-[inset_0_0_0_1.5px_var(--red-pencil)]",
  idle: "bg-transparent shadow-[inset_0_-2px_0_var(--rule)]",
  off: "bg-transparent",
  future: "bg-transparent",
};
