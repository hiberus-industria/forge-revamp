import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Keyboard, Minus, Plus } from "lucide-react";
import { type CSSProperties, Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { ApiError, unwrap } from "../api/client.ts";
import { reading } from "../api/reading.ts";
import { useApp } from "../app-context.tsx";
import { AssignPicker } from "../components/assign-picker.tsx";
import { List, ListGroup, ListHead, ListRow } from "../components/list.tsx";
import {
  Columns,
  Empty,
  INSET,
  LoadFailed,
  Loading,
  PageHeader,
  Section,
} from "../components/page.tsx";
import { RowMenu } from "../components/row-menu.tsx";
import {
  SelectAll,
  SelectionBar,
  SelectList,
  SelectRow,
  useSelection,
} from "../components/selection.tsx";
import { Button } from "../components/ui/button.tsx";
import { ButtonGroup } from "../components/ui/button-group.tsx";
import { Kbd } from "../components/ui/kbd.tsx";
import { toast } from "../components/ui/toast.tsx";
import { Hint } from "../components/ui/tooltip.tsx";
import { cn } from "../lib/utils.ts";
import {
  addIsoDays,
  formatDayTitle,
  formatEuros,
  formatMinutes,
  formatNumber,
  formatWeek,
  type IsoDay,
  isoDay,
  madridDate,
  mondayOf,
  monthName,
  parseIsoDay,
  weekdayIndex,
  workWeek,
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
  workdayBar,
  workdayNote,
} from "./timesheet-model.ts";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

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

/** El laborable anterior o siguiente: las flechas se saltan el fin de semana (está en el mes). */
const step = (day: IsoDay, delta: 1 | -1): IsoDay => {
  let next = addIsoDays(day, delta);
  while (weekdayIndex(next) >= 5) next = addIsoDays(next, delta);
  return next;
};

/**
 * Horas (D62, visual-direction § Horas): la revisión diaria. La hoja del día (una línea por tarea,
 * «Sin tarea» agrupado con su asignación, la jornada y confirmar) y, al lado, el mes para ir a
 * cualquier día. Atajos: `j`/`k` para moverse, `+`/`−` 15 min, `⌘↵` confirmar.
 */
export function TimesheetScreen() {
  const search = timesheetSearch(useSearch({ strict: false }));
  const navigate = useNavigate();
  const today = isoDay(madridDate(new Date()));
  const thisWeek = useDays(mondayOf(today), addIsoDays(mondayOf(today), 6));
  // Sin `?day`: el día pasado sin confirmar más antiguo de esta semana, o hoy.
  const shownWeek = reading(thisWeek);
  const day = search.day ?? (shownWeek.data ? defaultDay(today, shownWeek.data) : null);
  const month = monthRange(day ?? today);
  const monthDays = useDays(month.from, month.to);
  const shownMonth = reading(monthDays);
  const key = useRedmineKey();
  const go = (next: IsoDay) => void navigate({ to: "/timesheet", search: { day: next } });
  if (!day) {
    return (
      <>
        <PageHeader title={shownWeek.failed ? "Horas" : null} />
        <Section title="El día">
          {shownWeek.failed ? (
            <LoadFailed what="los días de la semana" onRetry={() => void thisWeek.refetch()} />
          ) : (
            <Loading />
          )}
        </Section>
      </>
    );
  }
  const waiting = (shownMonth.data ?? []).some(
    (d) => d.status === "confirmed" && (d.export === "pending" || d.export === "retrying"),
  );
  return (
    <DayView
      day={day}
      today={today}
      keyState={key.state}
      onSelect={go}
      aside={
        <>
          <MonthSection
            day={day}
            today={today}
            days={shownMonth.data}
            failed={shownMonth.failed}
            onRetry={() => void monthDays.refetch()}
            onSelect={go}
          />
          {key.state === "missing" || key.state === "invalid" ? (
            <Section title="Tu clave de Redmine">
              <p className="mb-3">
                {key.state === "invalid"
                  ? "Redmine ya no acepta tu clave."
                  : "Sin clave, tus horas no llegan a Redmine."}
                {waiting ? " Las que esperan se enviarán al guardarla." : ""}
              </p>
              <RedmineKeyForm />
            </Section>
          ) : null}
        </>
      }
    />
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
  onSelect: (day: IsoDay) => void;
  aside: ReactNode;
}) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const dayKey = ["timesheet-day", props.day] as const;
  const query = useQuery({
    queryKey: dayKey,
    queryFn: async () =>
      unwrap(await api.GET("/v1/me/timesheets/{date}", { params: { path: { date: props.day } } })),
  });
  const { data, failed } = reading(query);
  const [drafts, setDrafts] = useState<ReadonlyMap<string, number>>(new Map());
  /** La fila de los atajos; ninguna hasta que se usa el teclado. */
  const [row, setRow] = useState<number | null>(null);
  const [justConfirmed, setJustConfirmed] = useState(false);

  // Al cambiar de día se olvidan los borradores y la fila.
  // biome-ignore lint/correctness/useExhaustiveDependencies: se reinicia solo al cambiar de día.
  useEffect(() => {
    setDrafts(new Map());
    setRow(null);
    setJustConfirmed(false);
  }, [props.day]);

  const put = (next: TimesheetDay) => queryClient.setQueryData(dayKey, next);

  /** Un 409 (el día cambió, D154): se recarga y se dice por qué. */
  const onFailure = async (error: unknown, fallback: string) => {
    if (error instanceof ApiError && error.status === 409) {
      setDrafts(new Map());
      await query.refetch();
    }
    toast(problemText(error, fallback), true);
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
      const { title, warning } = input.option;
      toast(
        warning
          ? `Asignado a ${title}, pero sigue «Sin tarea»: ${warning}.`
          : `Asignado a ${title}.`,
        !!warning,
      );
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
      toast("Asignación deshecha.");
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
      toast("Día reabierto. Lo enviado sigue en Redmine hasta que vuelvas a confirmar.");
      void refreshAfterChange(queryClient);
    },
    onError: (error) => onFailure(error, "No se pudo reabrir el día."),
  });

  const minutesOf = (line: Line) => drafts.get(line.id) ?? line.minutes;
  const editable = !!data && data.status === "open" && !data.periodClosed;
  const adjust = (line: Line | undefined, delta: number) => {
    if (!line || !editable) return;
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
        setRow((r) => (r === null ? 0 : Math.min(lines.length - 1, r + 1)));
      } else if (e.key === "k") {
        setRow((r) => Math.max(0, (r ?? 0) - 1));
      } else if (e.key === "+" || e.key === "=") {
        adjust(lines[row ?? 0], STEP);
      } else if (e.key === "-" || e.key === "−") {
        adjust(lines[row ?? 0], -STEP);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const header = (
    <PageHeader
      context={formatWeek(workWeek(parseIsoDay(props.day)))}
      title={formatDayTitle(props.day)}
      lead={data ? dayStatus(data, props.keyState) : null}
      actions={
        <ButtonGroup label="Cambiar de día">
          <Button
            size="icon"
            aria-label="Día anterior"
            onClick={() => props.onSelect(step(props.day, -1))}
          >
            <ChevronLeft aria-hidden />
          </Button>
          <Button disabled={props.day === props.today} onClick={() => props.onSelect(props.today)}>
            Hoy
          </Button>
          <Button
            size="icon"
            aria-label="Día siguiente"
            onClick={() => props.onSelect(step(props.day, 1))}
          >
            <ChevronRight aria-hidden />
          </Button>
        </ButtonGroup>
      }
    />
  );
  if (!data) {
    return (
      <>
        {header}
        <Columns aside={props.aside}>
          <Section title="El día">
            {failed ? (
              <LoadFailed what="las horas del día" onRetry={() => void query.refetch()} />
            ) : (
              <Loading />
            )}
          </Section>
        </Columns>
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
      {header}
      <Columns aside={props.aside}>
        <Section
          flush
          title={dayHeadline(data, total)}
          aside={
            data.uses > 0 ? (
              <>
                {formatEuros(cost)} en IA
                {editable ? <Shortcuts /> : null}
              </>
            ) : undefined
          }
        >
          {data.uses === 0 ? (
            <div className={cn(INSET, "pb-5")}>
              <Empty
                message={
                  props.day > props.today
                    ? "Este día aún no ha llegado."
                    : "Si usaste IA y no sale aquí, revisa tus dispositivos en Ajustes."
                }
              />
            </div>
          ) : (
            <>
              <List
                label="Horas del día"
                columns="minmax(0, 1fr) max-content max-content max-content max-content"
                mobile="minmax(0, 1fr) max-content"
              >
                {data.lines.length > 0 ? (
                  <ListHead>
                    <span>Tarea</span>
                    <span>Origen</span>
                    <span className={editable ? "text-center" : "num"}>Horas</span>
                    <span className="num">Coste</span>
                    <span />
                  </ListHead>
                ) : null}
                {data.lines.map((line, i) => (
                  <LineRow
                    key={line.id}
                    line={line}
                    index={i}
                    minutes={minutesOf(line)}
                    editable={editable}
                    confirmed={confirmed}
                    keyState={props.keyState}
                    animate={justConfirmed}
                    selected={editable && i === row}
                    onAdjust={(delta) => adjust(line, delta)}
                    actions={[
                      ...line.origins.flatMap(({ workItem }) =>
                        workItem
                          ? [
                              {
                                label: `Ver la issue #${workItem.number}`,
                                run: () =>
                                  void navigate({
                                    to: "/work-items/$id",
                                    params: { id: workItem.id },
                                  }),
                              },
                            ]
                          : [],
                      ),
                      ...(hasManual(line) && editable && !busy
                        ? [{ label: "Deshacer la asignación", run: () => undo.mutate(line.id) }]
                        : []),
                    ]}
                  />
                ))}
              </List>
              {groups.length > 0 ? (
                <UnassignedRows
                  groups={groups}
                  editable={editable}
                  busy={busy}
                  onAssign={(picked, option) =>
                    assign.mutateAsync({
                      ...(picked.length === 1
                        ? { groupKey: picked[0]?.key ?? "" }
                        : { usageEventIds: picked.flatMap((g) => g.usageEventIds) }),
                      option,
                    })
                  }
                />
              ) : null}
              <div
                className={cn(
                  INSET,
                  "flex flex-wrap items-center justify-between gap-x-8 gap-y-4 border-t border-ink pt-4 pb-3",
                )}
              >
                <div className="min-w-0 flex-[1_1_240px]">
                  {confirmed ? null : <WorkdayBar bar={workdayBar(data, total)} />}
                  <p className="type-caption text-pretty text-graphite">
                    {confirmed ? confirmedNote(data, props.keyState) : workdayNote(data, total)}
                  </p>
                  {late ? <p className="type-caption mt-1 text-graphite">{late}</p> : null}
                </div>
                {data.periodClosed ? null : confirmed ? (
                  <Button
                    className="@max-xl:w-full"
                    disabled={busy}
                    onClick={() => reopen.mutate()}
                  >
                    Reabrir día
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    className="@max-xl:w-full"
                    disabled={!confirmable || busy}
                    onClick={() => confirm.mutate()}
                    title={groups.length > 0 ? "Antes, asigna lo que está sin tarea" : "Ctrl Intro"}
                  >
                    {confirm.isPending ? "Confirmando…" : CONFIRM_LABEL}
                  </Button>
                )}
              </div>
            </>
          )}
        </Section>
      </Columns>
    </>
  );
}

/** La jornada: lo de Forge, rayado; lo que ya estaba en Redmine, en gris; y una raya donde acaba. */
function WorkdayBar(props: { bar: { forge: number; tracker: number; goal: number } | null }) {
  const { bar } = props;
  if (!bar) return null;
  return (
    <span aria-hidden className="relative mb-2 flex h-2 max-w-[360px] rounded-[2px] bg-track">
      <span className="hatch-fine rounded-l-[2px]" style={{ width: `${bar.forge * 100}%` }} />
      <span className="bg-graphite/40" style={{ width: `${bar.tracker * 100}%` }} />
      <span
        className="absolute -inset-y-1 w-0.5 -translate-x-full bg-ink"
        style={{ left: `${bar.goal * 100}%` }}
      />
    </span>
  );
}

function LineRow(props: {
  line: Line;
  index: number;
  minutes: number;
  editable: boolean;
  confirmed: boolean;
  keyState: KeyState;
  animate: boolean;
  selected: boolean;
  onAdjust: (delta: number) => void;
  actions: Parameters<typeof RowMenu>[0]["actions"];
}) {
  const { line } = props;
  const code = line.chargeCode;
  const exportNote = props.confirmed ? lineExportNote(line.export, props.keyState) : null;
  // Lápiz → tinta al confirmar (DESIGN.md › Motion), fila a fila.
  const pen = cn("pen", props.confirmed ? "ink" : "pencil");
  const delay = { transitionDelay: props.animate ? `${props.index * 110}ms` : "0ms" };
  return (
    <ListRow selected={props.selected} className="items-center">
      <span className="min-w-0">
        <span className="block truncate" title={code ? chargeCodeTitle(code) : undefined}>
          {code ? chargeCodeTitle(code) : "Sin tarea"}
        </span>
        {code ? (
          <span
            className="type-caption block truncate text-graphite"
            title={`${code.projectName}, ${code.clientName}`}
          >
            {code.projectName}, {code.clientName}
          </span>
        ) : null}
      </span>
      <span className="flex items-center gap-1 text-graphite @max-xl:hidden">
        {exportNote ? (
          <span className={cn("flex items-center", exportNote.rejected && "text-red-pencil")}>
            No enviada <Hint label="Por qué">{exportNote.text}</Hint>
          </span>
        ) : (
          lineOrigins(line)
        )}
      </span>
      <span
        className={cn(
          "@max-xl:order-1 @max-xl:justify-self-start",
          props.editable && "flex items-center rounded-md shadow-[inset_0_0_0_1px_var(--rule)]",
        )}
      >
        {props.editable ? (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Quitar 15 minutos"
            onClick={() => props.onAdjust(-STEP)}
          >
            <Minus aria-hidden />
          </Button>
        ) : null}
        <span
          className={cn(
            pen,
            "num font-strong",
            props.editable && "inline-block min-w-16 text-center",
          )}
          style={delay}
          title={
            line.minutesFinal !== null
              ? `Sugeridas: ${formatMinutes(line.minutesSuggested)}`
              : undefined
          }
        >
          {formatMinutes(props.minutes)}
        </span>
        {props.editable ? (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Añadir 15 minutos"
            onClick={() => props.onAdjust(STEP)}
          >
            <Plus aria-hidden />
          </Button>
        ) : null}
      </span>
      <span className={cn(pen, "num")} style={delay}>
        {line.costEur ? formatEuros(line.costEur) : "—"}
      </span>
      <span className="-my-2 w-6 @max-xl:order-2 @max-xl:justify-self-end">
        {props.actions.length > 0 ? (
          <RowMenu of={code ? chargeCodeTitle(code) : "esta línea"} actions={props.actions} />
        ) : null}
      </span>
    </ListRow>
  );
}

/** Los atajos del teclado, a mano sin ocupar sitio. */
const SHORTCUTS: readonly (readonly [string, readonly string[]])[] = [
  ["Cambiar de fila", ["j", "k"]],
  ["Quitar o añadir 15 min", ["−", "+"]],
  ["Confirmar el día", ["Ctrl", "↵"]],
];
const Shortcuts = () => (
  <span className="pointer-coarse:hidden">
    <Hint label="Atajos de teclado" icon={<Keyboard aria-hidden className="size-4" />}>
      <span className="grid grid-cols-[max-content_max-content] items-center gap-x-4 gap-y-1.5 py-0.5">
        {SHORTCUTS.map(([what, keys]) => (
          <Fragment key={what}>
            <span>{what}</span>
            <span className="flex gap-1">
              {keys.map((k) => (
                <Kbd key={k}>{k}</Kbd>
              ))}
            </span>
          </Fragment>
        ))}
      </span>
    </Hint>
  </span>
);

/**
 * Lo que no llegó por rama (D85). Se marca y se asigna desde la barra de lo marcado.
 */
function UnassignedRows(props: {
  groups: readonly Group[];
  editable: boolean;
  busy: boolean;
  onAssign: (picked: readonly Group[], option: TargetOption) => Promise<unknown>;
}) {
  const { groups, editable } = props;
  const selection = useSelection(groups.map((g) => g.key));
  const picked = groups.filter((g) => selection.keys.has(g.key));
  return (
    <SelectList
      label="Usos sin tarea"
      columns="minmax(0, 1fr) max-content max-content"
      mobile="minmax(0, 1fr) max-content"
    >
      <ListGroup>
        <span className="col-span-full flex items-center gap-4 @xl:gap-6">
          {editable ? <SelectAll selection={selection} count={groups.length} /> : null}
          <span className="flex-1 text-red-pencil">Sin tarea</span>
          {editable && picked.length === 0 ? (
            <span className="type-caption font-normal text-graphite">Marca para asignar</span>
          ) : null}
        </span>
      </ListGroup>
      <SelectionBar selection={selection}>
        <AssignPicker
          label="Asignar a…"
          ariaLabel={`Asignar ${picked.map(groupLabel).join(", ")} a una tarea o issue`}
          disabled={props.busy}
          onPick={(option) =>
            void props.onAssign(picked, option).then(selection.clear, () => undefined)
          }
        />
      </SelectionBar>
      {groups.map((g) => {
        const warning = g.workItems.map((w) => `${capital(chargeCodeWarning(w))}.`).join(" ");
        const under = warning || groupDetail(g);
        return (
          <SelectRow
            key={g.key}
            id={g.key}
            name={`Marcar ${groupLabel(g)}`}
            selection={selection}
            done={!editable}
          >
            <span className="min-w-0">
              <span className="block truncate" title={groupLabel(g)}>
                {groupLabel(g)}
              </span>
              <span
                title={under}
                className={cn(
                  "type-caption block truncate",
                  warning ? "text-red-pencil" : "text-graphite",
                )}
              >
                {under}
              </span>
            </span>
            <span className="num text-graphite @max-xl:hidden">
              {g.uses === 1 ? "1 llamada" : `${formatNumber(g.uses)} llamadas`}
            </span>
            <span className="num pencil">{formatEuros(g.costEur)}</span>
          </SelectRow>
        );
      })}
    </SelectList>
  );
}

const capital = (s: string): string => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

/** El mes, de lunes a domingo: el estado de cada día y el camino a cualquiera de ellos. */
function MonthSection(props: {
  day: IsoDay;
  today: IsoDay;
  days: readonly DaySummary[] | undefined;
  failed: boolean;
  onRetry: () => void;
  onSelect: (day: IsoDay) => void;
}) {
  const { from, to } = monthRange(props.day);
  const title = capital(monthName(parseIsoDay(props.day).month));
  return (
    <Section
      title={title}
      aside={
        <span className="-mr-2 flex">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Mes anterior"
            onClick={() => props.onSelect(step(from, -1))}
          >
            <ChevronLeft aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Mes siguiente"
            disabled={to >= props.today}
            onClick={() => props.onSelect(step(to, 1))}
          >
            <ChevronRight aria-hidden />
          </Button>
        </span>
      }
    >
      {props.failed ? (
        <LoadFailed what="los días del mes" onRetry={props.onRetry} />
      ) : !props.days ? (
        <Loading />
      ) : (
        <>
          <MonthGrid
            cells={monthCells(props.days, props.today)}
            day={props.day}
            today={props.today}
            onSelect={props.onSelect}
          />
          <p className="type-caption mt-3 text-graphite">{monthNote(props.days, props.today)}</p>
        </>
      )}
    </Section>
  );
}

function MonthGrid(props: {
  cells: readonly MonthCell[];
  day: IsoDay;
  today: IsoDay;
  onSelect: (day: IsoDay) => void;
}) {
  const first = props.cells[0]?.day ?? props.day;
  return (
    <div className="max-w-[420px] @max-xl:mx-auto">
      <div aria-hidden className="type-tick mb-1 grid grid-cols-7 text-center text-graphite">
        {["L", "M", "X", "J", "V", "S", "D"].map((d) => (
          <span key={d}>{d}</span>
        ))}
      </div>
      <ol
        className="grid grid-cols-7 gap-1 [&>li:first-child]:col-start-(--first)"
        style={{ "--first": weekdayIndex(first) + 1 } as CSSProperties}
      >
        {props.cells.map((cell) => {
          const on = cell.day === props.day;
          return (
            <li key={cell.day}>
              <button
                type="button"
                aria-label={cell.label}
                aria-current={on ? "date" : undefined}
                title={cell.label}
                onClick={() => props.onSelect(cell.day)}
                className={cn(
                  "pen type-caption relative flex h-8 w-full cursor-pointer items-center justify-center rounded-md tabular-nums pointer-coarse:h-11",
                  MONTH_CELL[cell.kind],
                  on && "outline-2 outline-offset-1 outline-ink",
                )}
              >
                <span className={cell.day === props.today ? "today px-1" : undefined}>
                  {cell.n}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const MONTH_CELL: Record<MonthCell["kind"], string> = {
  confirmed: "bg-ink text-on-ink",
  failed:
    "bg-ink text-on-ink after:absolute after:inset-x-0 after:bottom-0 after:h-1 after:rounded-b-md after:bg-red-pencil",
  pending: "font-strong text-red-pencil shadow-[inset_0_0_0_1.5px_var(--red-pencil)]",
  idle: "bg-track/60 text-graphite hover:bg-track",
  off: "text-graphite hover:bg-hover-veil",
  future: "text-graphite hover:bg-hover-veil",
};
