import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { ApiError, unwrap } from "../api/client.ts";
import { useApp, useCurrentMe } from "../app-context.tsx";
import { DayBars } from "../components/day-bars.tsx";
import {
  ISSUE_NUMBERS,
  TraceGroup,
  TraceLegend,
  TraceList,
  TraceRow,
} from "../components/issue-trace.tsx";
import {
  CallToAction,
  Columns,
  Empty,
  First,
  LoadFailed,
  Loading,
  PageHeader,
  Section,
} from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import {
  formatEuros,
  formatWeek,
  isoDay,
  madridDate,
  monthName,
  roundEuros,
  workWeek,
} from "../locale.ts";
import {
  axis,
  bars,
  closeNote,
  groupTotal,
  type HomeDashboard,
  homeHeadline,
  issueMeta,
  pendingAction,
  type WeekIssue,
} from "./home-issues.ts";
import { forecastNote, hasSpend, type MonthSpend, spendBars, spendTitle } from "./home-spend.ts";
import { type Onboarding, reminder } from "./onboarding-model.ts";
import { noteText } from "./work-unit-text.ts";

/** El nombre de pila; el nombre completo va en la navegación. */
export const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? name;

/**
 * Tu trabajo (D36): la semana de la persona. Sus issues con su trazo y el hecho de su nota (D91) y,
 * al lado, lo que falta por confirmar en Horas (D167) y su gasto del mes (D82). Un manager abre la
 * semana de cualquier persona con `?person=` (D92); sin el rol, la API responde 403.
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
  const week = formatWeek(workWeek(today));
  return (
    <>
      <PageHeader
        context={week}
        title={
          data ? homeHeadline(data.issues.items, who) : who ? `La semana de ${who}` : "Tu semana"
        }
      />
      {other ? null : <OnboardingReminder onboarding={me.onboarding} />}
      {home.error ? (
        <Section title="Issues">
          <LoadFailed what="los datos de la semana" onRetry={() => void home.refetch()} />
        </Section>
      ) : (
        <Columns
          aside={
            <>
              {/* Lo pendiente es de quien mira: no se ofrece en la semana de otra persona. */}
              {data && !other && pendingAction(data.pending, isoDay(today)) ? (
                <First>
                  <PendingSection data={data} today={isoDay(today)} />
                </First>
              ) : null}
              {data ? (
                <SpendSection spend={data.spend} today={data.today} own={!other} />
              ) : (
                <Section title={`Tu gasto en ${monthName(today.month)}`}>
                  <Loading />
                </Section>
              )}
            </>
          }
        >
          {data ? (
            <IssuesSection data={data} own={!other} />
          ) : (
            <Section title="Issues">
              <Loading />
            </Section>
          )}
        </Columns>
      )}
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
            ? "El trabajo de otra persona es para managers"
            : "Esa persona no está en Forge"
        }
      />
      <Section title="Acceso">
        <Empty
          message="Cada persona ve su semana; la de los demás, solo quien gestiona el equipo."
          action={
            <Button asChild>
              <Link to="/" search={{}}>
                Ir a tu semana
              </Link>
            </Button>
          }
        />
      </Section>
    </>
  );
}

/** Lo que falta por confirmar en Horas y cuándo se cierra el mes; sin nada pendiente, no sale. */
function PendingSection(props: { data: HomeDashboard; today: string }) {
  const action = pendingAction(props.data.pending, props.today);
  const close = closeNote(props.data.close);
  if (!action) return null;
  return (
    <Section title="Horas">
      <CallToAction
        action={
          <Button asChild variant="primary">
            <Link to="/timesheet" search={{ day: action.day }}>
              {action.label}
            </Link>
          </Button>
        }
      >
        {action.figure ? <p className="type-figure tabular-nums">{action.figure}</p> : null}
        <p className="type-caption text-graphite">
          {action.note}
          {close ? `. ${close}` : ""}
        </p>
      </CallToAction>
    </Section>
  );
}

function IssuesSection(props: { data: HomeDashboard; own: boolean }) {
  const { data, own } = props;
  const items = data.issues.items;
  if (items.length === 0) {
    return (
      <Section title="Issues">
        <Empty
          message="Esta semana no hay issues con uso de IA."
          why="Forge las reconoce por la rama. Lo que no tiene rama de una issue se reparte en Horas."
          action={
            own ? (
              <Button asChild>
                <Link to="/timesheet">Ir a Horas</Link>
              </Button>
            ) : undefined
          }
        />
      </Section>
    );
  }
  const ax = axis(data.issues.from, data.issues.to, data.today);
  const barsOf = bars(items, ax.days);
  const groups = [
    { label: "Entregadas", items: items.filter((i) => i.delivered) },
    { label: "En curso", items: items.filter((i) => !i.delivered) },
  ].filter((g) => g.items.length > 0);
  return (
    <Section
      flush
      title="Issues"
      aside={
        <TraceLegend
          high={items.some((i) => i.sessions.some((s) => s.highContext))}
          normal={items.some((i) => i.unit?.normal.durationDays.median)}
        />
      }
    >
      <TraceList
        label={own ? "Tus issues" : "Issues de la semana"}
        axis={ax}
        numbers={ISSUE_NUMBERS}
        times
      >
        {groups.map((g) => (
          <TraceGroup key={g.label} label={g.label} sum={groupTotal(g.items)} times>
            {g.items.map((item) => (
              <TraceRow
                key={item.id}
                item={item}
                title={item.title}
                meta={issueMeta(item)}
                cost={formatEuros(item.costEur)}
                costNote={totalNote(item)}
                note={item.unit?.note ? noteText(item.unit.note) : null}
                bars={barsOf.get(item.id) ?? []}
                axis={ax}
              />
            ))}
          </TraceGroup>
        ))}
      </TraceList>
    </Section>
  );
}

/** Si la issue costó más con los usos de otras personas: «de 40,10 €». */
const totalNote = (item: WeekIssue): string | null => {
  const total = item.unit?.totalCostEur;
  if (!total || roundEuros(total) === roundEuros(item.costEur)) return null;
  return `de ${formatEuros(total)}`;
};

/** El gasto del mes (D82): el total, su previsión, un día por columna y lo de cada suscripción. */
function SpendSection(props: { spend: MonthSpend; today: string; own: boolean }) {
  const { spend } = props;
  const title = spendTitle(spend, props.own);
  if (!hasSpend(spend)) {
    return (
      <Section title={title}>
        <Empty message="Aún no hay gasto este mes." />
      </Section>
    );
  }
  const note = forecastNote(spend);
  return (
    <Section title={title}>
      <p className="type-figure tabular-nums">{formatEuros(spend.totalEur)}</p>
      {note ? <p className="type-caption text-graphite">{note}</p> : null}
      <div className="mt-4">
        <DayBars label="Gasto por día" bars={spendBars(spend, props.today)} height={64} />
      </div>
      <dl className="type-caption mt-3">
        {spend.subscriptions.map((s) => (
          <div key={s.id} className="flex justify-between gap-4 border-t border-rule py-1.5">
            <dt className="min-w-0 truncate">{s.name}</dt>
            <dd className="num">{formatEuros(s.costEur)}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

/** Primeros pasos sin terminar (D169): cuántos faltan y cómo seguir. */
function OnboardingReminder(props: { onboarding: Onboarding }) {
  const text = reminder(props.onboarding);
  if (!text) return null;
  return (
    <Section title="Primeros pasos">
      <Empty
        message={text.message}
        why={text.why}
        action={
          <Button asChild variant="primary">
            <Link to="/onboarding">Seguir con los primeros pasos</Link>
          </Button>
        }
      />
    </Section>
  );
}
