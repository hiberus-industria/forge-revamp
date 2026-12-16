import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { ApiError, unwrap } from "../api/client.ts";
import { useApp, useCurrentMe } from "../app-context.tsx";
import { TraceGroup, TraceLegend, TraceList, TraceRow } from "../components/issue-trace.tsx";
import { EmptyState, LoadFailed, PageHeader, Sheet, Sheets } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { cn } from "../lib/utils.ts";
import { formatEuros, formatWeek, madridDate, monthName, roundEuros, workWeek } from "../locale.ts";
import {
  axis,
  bars,
  closeNote,
  groupTotal,
  type HomeDashboard,
  homeHeadline,
  issueMeta,
  issuesTitle,
  pendingAction,
  type WeekIssue,
} from "./home-issues.ts";
import {
  forecastNote,
  hasSpend,
  type MonthSpend,
  type SpendCell,
  spendCells,
  spendTitle,
} from "./home-spend.ts";
import { type Onboarding, reminder } from "./onboarding-model.ts";
import { costTimes, noteText } from "./work-unit-text.ts";

/** El nombre de pila para el saludo; el nombre completo va en la navegación. */
export const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? name;

/**
 * Tu trabajo (D36): la semana de la persona. Cabecera con lo que dice la semana y, si hay un día
 * sin confirmar, «Confirmar el jueves 17» (D167); «Tus issues» con su trazo, sus hitos, lo normal de
 * su tipo y la nota de la semana al margen (D91, P3.4b), y su gasto del mes (D82). Un manager abre
 * la semana de cualquier persona con `?person=` (D92); sin el rol, la API responde 403.
 */
export function HomeScreen() {
  const { api } = useApp();
  const me = useCurrentMe();
  const { person } = useSearch({ strict: false }) as { person?: string };
  const other = person !== undefined && person !== me.id ? person : null;
  const today = madridDate(new Date());
  const home = useQuery({
    queryKey: ["dashboards", "home", other],
    queryFn: async () =>
      unwrap(
        await api.GET("/v1/dashboards/home", {
          params: { query: other ? { personId: other } : {} },
        }),
      ),
  });
  const data = home.data;
  if (other && home.error instanceof ApiError && [403, 404].includes(home.error.status)) {
    return <NotYours forbidden={home.error.status === 403} />;
  }
  const who = other ? firstName(data?.person.name ?? "Otra persona") : null;
  const headline = data ? homeHeadline(data.issues.items, who) : null;
  // Lo pendiente de «Horas» y el cierre son de quien mira: no se ofrecen en la semana de otra persona.
  const action = data && !other ? pendingAction(data.pending) : null;
  const close = data && !other ? closeNote(data.close) : null;
  const lead = headline
    ? [headline.lead, action ? null : close].filter(Boolean).join(" ") || undefined
    : undefined;
  const week = formatWeek(workWeek(today));
  return (
    <>
      <PageHeader
        context={who ? `${who}. ${week}` : week}
        title={headline?.title ?? (other ? "Su semana." : `${firstName(me.name)}, tu semana.`)}
        lead={home.error ? "No se pudo cargar la semana." : lead}
        action={
          action ? (
            <>
              <Button asChild size="lg" variant="primary">
                <Link to="/timesheet" search={{ day: action.day }}>
                  {action.label}
                </Link>
              </Button>
              <span className="type-caption text-graphite">
                {action.note}
                {close ? ` ${close}` : ""}
              </span>
            </>
          ) : undefined
        }
      />
      <Sheets>
        {other ? null : <OnboardingReminder onboarding={me.onboarding} />}
        {home.error ? (
          <Sheet title="Tus issues">
            <LoadFailed what="la semana" onRetry={() => void home.refetch()} />
          </Sheet>
        ) : data ? (
          <IssuesSheet data={data} own={!other} />
        ) : (
          <Sheet title="Tus issues">
            <p className="text-graphite">Cargando…</p>
          </Sheet>
        )}
        {home.error ? null : data ? (
          <SpendSheet spend={data.spend} today={data.today} own={!other} />
        ) : (
          <Sheet title={`Tu gasto en ${monthName(today.month)}`}>
            <p className="text-graphite">Cargando…</p>
          </Sheet>
        )}
      </Sheets>
    </>
  );
}

/** La semana de otra persona sin el rol de manager (D92), o una persona que no existe. */
function NotYours(props: { forbidden: boolean }) {
  return (
    <>
      <PageHeader
        context="Tu trabajo"
        title={
          props.forbidden
            ? "El trabajo de otra persona es para managers."
            : "Esa persona no está en Forge."
        }
      />
      <Sheet title="Acceso">
        <EmptyState
          message={
            props.forbidden
              ? "Tu cuenta no tiene el rol de manager."
              : "Puede que el enlace esté mal copiado."
          }
          why={
            props.forbidden
              ? "Cada persona ve su semana; la de los demás, solo quien gestiona el equipo."
              : undefined
          }
          action={
            <Button asChild>
              <Link to="/" search={{}}>
                Ir a tu semana
              </Link>
            </Button>
          }
        />
      </Sheet>
    </>
  );
}

/** Hoja «Tus issues» (visual-direction § El trazo de la issue): etiqueta | trazo | nota. */
function IssuesSheet(props: { data: HomeDashboard; own: boolean }) {
  const { data, own } = props;
  const items = data.issues.items;
  const title = issuesTitle(
    data.issues.from,
    data.issues.to,
    data.today,
    own ? "Tus issues" : "Issues",
  );
  if (items.length === 0) {
    return (
      <Sheet title={title}>
        <EmptyState
          message="Esta semana no hay issues con uso de IA."
          why="Forge las reconoce por la rama en la que trabajas. Lo que no tiene rama de una issue se reparte en Horas."
          action={
            own ? (
              <Button asChild>
                <Link to="/timesheet">Ir a Horas</Link>
              </Button>
            ) : undefined
          }
        />
      </Sheet>
    );
  }
  const ax = axis(data.issues.from, data.issues.to, data.today);
  const traceItems = items.map((i) => ({ ...i, sessions: i.sessions }));
  const barsOf = bars(traceItems, ax.days);
  const groups = [
    { label: "Entregadas", items: traceItems.filter((i) => i.delivered), sum: "" },
    { label: "En curso", items: traceItems.filter((i) => !i.delivered), sum: " hasta hoy" },
  ].filter((g) => g.items.length > 0);
  const pending = new Set(own ? data.pending.unconfirmed : []);
  const quiet = items.every((i) => !i.unit?.note);
  return (
    <Sheet title={title} aside={<TraceLegend />}>
      <TraceList label={own ? "Tus issues" : "Issues de la semana"} axis={ax}>
        {groups.map((g) => (
          <TraceGroup key={g.label} label={g.label} sum={`${groupTotal(g.items)}${g.sum}`}>
            {g.items.map((item) => (
              <TraceRow
                key={item.id}
                item={item}
                title={item.title}
                meta={issueMeta(item)}
                cost={formatEuros(item.costEur)}
                times={costTimes(item.unit)}
                costNote={totalNote(item)}
                note={item.unit?.note ? noteText(item.unit.note) : null}
                bars={barsOf.get(item.id) ?? []}
                axis={ax}
                pending={pending}
              />
            ))}
          </TraceGroup>
        ))}
      </TraceList>
      {quiet ? <p className="pencil type-caption mt-4">Nada que anotar al margen.</p> : null}
    </Sheet>
  );
}

/** Si la issue costó más con los usos de otras personas: «de 40,10 € en total». */
const totalNote = (item: WeekIssue): string | null => {
  const total = item.unit?.totalCostEur;
  if (!total || roundEuros(total) === roundEuros(item.costEur)) return null;
  return `de ${formatEuros(total)} en total`;
};

/**
 * Hoja «Tu gasto en <mes>» (D82, visual-direction § Tu trabajo): una columna por día, el total en el
 * título, la previsión al margen y el coste de cada suscripción en una línea. Sin rojo.
 */
function SpendSheet(props: { spend: MonthSpend; today: string; own: boolean }) {
  const { spend } = props;
  const note = forecastNote(spend);
  if (!hasSpend(spend)) {
    return (
      <Sheet title={spendTitle(spend, props.own)}>
        <EmptyState
          message="Aún no hay gasto valorado este mes."
          why="Forge calcula el coste de cada uso con el precio de su suscripción."
        />
      </Sheet>
    );
  }
  const cells = spendCells(spend, props.today);
  const columns = { gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` };
  return (
    <Sheet
      title={spendTitle(spend, props.own)}
      aside={note ? <span className="pencil">{note}</span> : null}
    >
      <ol aria-label="Gasto por día" className="grid h-14 items-end gap-[3px]" style={columns}>
        {cells.map((cell) => (
          <li
            key={cell.n}
            title={cell.label}
            aria-label={cell.label}
            className="flex h-full items-end"
          >
            <Bar cell={cell} />
          </li>
        ))}
      </ol>
      <div aria-hidden className="mt-1 grid gap-[3px] border-t border-rule pt-0.5" style={columns}>
        {cells.map((cell) => (
          <span
            key={cell.n}
            className={cn(
              "type-day-number text-center",
              cell.isToday ? "highlight-label text-ink" : "text-graphite @max-[760px]:invisible",
            )}
          >
            {cell.n}
          </span>
        ))}
      </div>
      <p className="type-caption mt-4 flex flex-wrap gap-x-5 gap-y-1 text-graphite">
        {spend.subscriptions.map((s) => (
          <span key={s.id}>
            {s.name} <span className="num ink">{formatEuros(s.costEur)}</span>
          </span>
        ))}
      </p>
    </Sheet>
  );
}

/** Primeros pasos sin terminar (EmptyStates, D169): cuántos faltan y cómo seguir. */
function OnboardingReminder(props: { onboarding: Onboarding }) {
  const text = reminder(props.onboarding);
  if (!text) return null;
  return (
    <Sheet title="Primeros pasos">
      <EmptyState
        message={text.message}
        why={text.why}
        action={
          <Button asChild variant="primary">
            <Link to="/onboarding">Seguir con los primeros pasos</Link>
          </Button>
        }
      />
    </Sheet>
  );
}

/** Alto de la tira en px (h-14 = 56 px, con 4 px de aire arriba). */
const BAR_MAX = 52;

function Bar({ cell }: { cell: SpendCell }) {
  switch (cell.kind) {
    case "confirmed":
    case "unconfirmed":
      return (
        <span
          className={cn(
            "block w-full rounded-t-[2px]",
            cell.kind === "confirmed" ? "bg-ink" : "hatch",
          )}
          style={{ height: `${Math.round(cell.height * BAR_MAX)}px` }}
        />
      );
    case "empty":
      return <span className="block h-0.5 w-full bg-rule" />;
    case "future":
      return <span className="block w-full border-t-2 border-dashed border-rule" />;
    case "off":
      return null;
  }
}
