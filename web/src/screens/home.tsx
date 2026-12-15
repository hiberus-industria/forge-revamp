import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { unwrap } from "../api/client.ts";
import { useApp, useCurrentMe } from "../app-context.tsx";
import { EmptyState, LoadFailed, PageHeader, Sheet, Sheets } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { cn } from "../lib/utils.ts";
import { formatEuros, formatWeek, madridDate, monthName, workWeek } from "../locale.ts";
import {
  axis,
  bars,
  baseline,
  closeNote,
  groupTotal,
  type HomeDashboard,
  homeHeadline,
  type Bar as IssueBar,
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

/** El nombre de pila para el saludo; el nombre completo va en la navegación. */
export const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? name;

/**
 * Tu trabajo (D36): la semana de la persona. Cabecera con lo que dice la semana y, si hay un día
 * sin confirmar, «Confirmar el jueves 17» (D167); «Tus issues» con su trazo y su coste (D165) y su
 * gasto del mes (D82). Hitos, lo normal de su tipo y notas al margen llegan con P3.4b.
 */
export function HomeScreen() {
  const { api } = useApp();
  const me = useCurrentMe();
  const today = madridDate(new Date());
  const home = useQuery({
    queryKey: ["dashboards", "home"],
    queryFn: async () => unwrap(await api.GET("/v1/dashboards/home")),
  });
  const data = home.data;
  const headline = data ? homeHeadline(data.issues.items) : null;
  const action = data ? pendingAction(data.pending) : null;
  const close = data ? closeNote(data.close) : null;
  const lead = headline
    ? [headline.lead, action ? null : close].filter(Boolean).join(" ") || undefined
    : undefined;
  return (
    <>
      <PageHeader
        context={formatWeek(workWeek(today))}
        title={headline?.title ?? `${firstName(me.name)}, tu semana.`}
        lead={home.error ? "No se pudo cargar tu semana." : lead}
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
        <OnboardingReminder onboarding={me.onboarding} />
        {home.error ? (
          <Sheet title="Tus issues">
            <LoadFailed what="tu semana" onRetry={() => void home.refetch()} />
          </Sheet>
        ) : data ? (
          <IssuesSheet data={data} />
        ) : (
          <Sheet title="Tus issues">
            <p className="text-graphite">Cargando…</p>
          </Sheet>
        )}
        {home.error ? null : data ? (
          <SpendSheet spend={data.spend} today={data.today} />
        ) : (
          <Sheet title={`Tu gasto en ${monthName(today.month)}`}>
            <p className="text-graphite">Cargando…</p>
          </Sheet>
        )}
      </Sheets>
    </>
  );
}

/** Hoja «Tus issues» (visual-direction § El trazo de la issue): etiqueta | trazo | nota. */
function IssuesSheet(props: { data: HomeDashboard }) {
  const { data } = props;
  const items = data.issues.items;
  const title = issuesTitle(data.issues.from, data.issues.to, data.today);
  if (items.length === 0) {
    return (
      <Sheet title={title}>
        <EmptyState
          message="Esta semana no hay issues con uso de IA."
          why="Forge las reconoce por la rama en la que trabajas. Lo que no tiene rama de una issue se reparte en Horas."
          action={
            <Button asChild>
              <Link to="/timesheet">Ir a Horas</Link>
            </Button>
          }
        />
      </Sheet>
    );
  }
  const ax = axis(data.issues.from, data.issues.to, data.today);
  const barsOf = bars(items, ax.days);
  const groups = [
    { label: "Entregadas", items: items.filter((i) => i.delivered), sum: "" },
    { label: "En curso", items: items.filter((i) => !i.delivered), sum: " hasta hoy" },
  ].filter((g) => g.items.length > 0);
  const pending = new Set(data.pending.unconfirmed);
  return (
    <Sheet
      title={title}
      aside={
        <span className="flex flex-wrap gap-x-4">
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="inline-block h-3 w-1.5 rounded-[1px] bg-ink" />
            sesión, alta si costó más
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="inline-block h-3 w-1.5 rounded-[1px] bg-graphite" />
            en curso
          </span>
        </span>
      }
    >
      <ul aria-label="Tus issues" className="flex flex-col">
        <li aria-hidden className={cn(TL, "@max-[760px]:hidden")}>
          <span />
          <span className="relative h-5">
            {ax.labels.map((l) => (
              <span
                key={l.index}
                className={cn(
                  "type-caption absolute top-0 whitespace-nowrap",
                  l.today ? "highlight-label text-ink" : "text-graphite",
                )}
                style={{ left: `${(l.index / ax.days.length) * 100}%` }}
              >
                {l.text}
              </span>
            ))}
          </span>
          <span />
        </li>
        {groups.map((g) => (
          <IssueGroup key={g.label} label={g.label} sum={`${groupTotal(g.items)}${g.sum}`}>
            {g.items.map((item) => (
              <IssueRow
                key={item.id}
                item={item}
                bars={barsOf.get(item.id) ?? []}
                days={ax.days}
                weekends={ax.weekends}
                pending={pending}
                today={data.today}
              />
            ))}
          </IssueGroup>
        ))}
      </ul>
    </Sheet>
  );
}

function IssueGroup(props: { label: string; sum: string; children: React.ReactNode }) {
  return (
    <>
      <li className="border-b border-ink pt-4 pb-2">
        <span className="font-strong">{props.label}</span>{" "}
        <span className="type-caption text-graphite">{props.sum}</span>
      </li>
      {props.children}
    </>
  );
}

/** Rejilla de tres columnas del trazo (DESIGN.md › Layout): etiqueta | trazo | nota al margen. */
const TL =
  "grid grid-cols-[minmax(220px,280px)_minmax(0,1fr)_minmax(120px,200px)] @max-[760px]:grid-cols-1";

const LANE = 56;
const BASE = 14;
const MAX_BAR = 38;

function IssueRow(props: {
  item: WeekIssue;
  bars: readonly IssueBar[];
  days: readonly string[];
  weekends: readonly number[];
  pending: ReadonlySet<string>;
  today: string;
}) {
  const { item, days } = props;
  const n = days.length;
  const x = (i: number) => `${(i / n) * 100}%`;
  const mid = (i: number) => `${((i + 0.5) / n) * 100}%`;
  const base = baseline(props.bars, n, item.delivered);
  return (
    <li className={cn(TL, "border-b border-rule last:border-b-0")}>
      <span className="flex min-w-0 flex-col py-3 pr-4">
        <Link
          to="/work-items/$id"
          params={{ id: item.id }}
          className="truncate no-underline hover:underline"
        >
          {item.title}
        </Link>
        <span className="type-caption mono truncate text-graphite">{issueMeta(item)}</span>
        <span className={cn("num text-left", item.delivered ? "ink" : "pencil")}>
          {formatEuros(item.costEur)}
        </span>
      </span>
      <span className="py-3">
        <span className="relative block" style={{ height: LANE }} aria-hidden>
          {props.weekends.map((i) => (
            <span
              key={`w${i}`}
              className="absolute top-0 bottom-0 bg-rule opacity-20"
              style={{ left: x(i), width: `${100 / n}%` }}
            />
          ))}
          {days.flatMap((d, i) =>
            props.pending.has(d)
              ? [
                  <span
                    key={`p${d}`}
                    className="absolute top-0 bottom-0 bg-red-pencil opacity-10"
                    style={{ left: x(i), width: `${100 / n}%` }}
                  />,
                ]
              : [],
          )}
          {base ? (
            <span
              className={cn(
                "absolute h-0.5",
                item.delivered
                  ? "bg-ink"
                  : "bg-[repeating-linear-gradient(90deg,var(--graphite)_0_4px,transparent_4px_7px)]",
              )}
              style={{
                bottom: BASE,
                left: x(base.from),
                width: `${((base.to + 1 - base.from) / n) * 100}%`,
              }}
            />
          ) : null}
          {props.bars.map((b) => (
            <span
              key={`${b.index}-${b.stack}`}
              title={b.label}
              className={cn(
                "absolute w-1.5 rounded-[1px]",
                item.delivered ? "bg-ink" : "bg-graphite",
              )}
              style={{
                bottom: BASE + 1,
                left: `calc(${mid(b.index)} + ${b.stack * 8 - 3}px)`,
                height: Math.max(5, Math.round(b.height * MAX_BAR)),
              }}
            />
          ))}
        </span>
        <span className="sr-only">
          {props.bars.length === 1 ? "1 sesión" : `${props.bars.length} sesiones`}:{" "}
          {props.bars.map((b) => b.label).join("; ")}
        </span>
      </span>
      <span className="pencil type-caption py-3 pl-4 @max-[760px]:hidden" />
    </li>
  );
}

/**
 * Hoja «Tu gasto en <mes>» (D82, visual-direction § Tu trabajo): una columna por día, el total en el
 * título, la previsión al margen y el coste de cada suscripción en una línea. Sin rojo.
 */
function SpendSheet(props: { spend: MonthSpend; today: string }) {
  const { spend } = props;
  const note = forecastNote(spend);
  if (!hasSpend(spend)) {
    return (
      <Sheet title={spendTitle(spend)}>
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
    <Sheet title={spendTitle(spend)} aside={note ? <span className="pencil">{note}</span> : null}>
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
