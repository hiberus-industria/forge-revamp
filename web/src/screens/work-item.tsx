import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { type ReactNode, useState } from "react";
import { ApiError, unwrap } from "../api/client.ts";
import { useApp, useCurrentMe } from "../app-context.tsx";
import { INKS, REST_INK } from "../components/inks.ts";
import { Columns, Empty, LoadFailed, Loading, PageHeader, Section } from "../components/page.tsx";
import { Breadcrumb } from "../components/ui/breadcrumb.tsx";
import { Button } from "../components/ui/button.tsx";
import { Table, TableCell, TableHead, TableRow } from "../components/ui/table.tsx";
import { isManager } from "../layout/navigation.ts";
import { cn } from "../lib/utils.ts";
import {
  formatEuros,
  formatNumber,
  formatShortWeekdayDay,
  type IsoDay,
  parseIsoDay,
  weekdayIndex,
} from "../locale.ts";
import { toolName } from "./timesheet-model.ts";
import {
  type Chart,
  type ChartEvent,
  chart as chartOf,
  contextText,
  effortText,
  githubUrl,
  measureRows,
  modelCosts,
  placement,
  prSize,
  sessionCalls,
  sessionDay,
  sheetContext,
  type WorkUnitSheet,
} from "./work-item-model.ts";
import { noteText } from "./work-unit-text.ts";

const Crumb = (props: { children?: ReactNode }) => {
  const parent = (
    <Link to="/work-items" className="link">
      Issues
    </Link>
  );
  return props.children ? <Breadcrumb parent={parent}>{props.children}</Breadcrumb> : parent;
};

/**
 * Ficha de la issue (D91, visual-direction § Ficha de la issue): sus sesiones y sus hitos y, al
 * lado, cómo queda frente a una normal de su tipo. Los nombres, solo para managers (D92).
 */
export function WorkItemScreen() {
  const { api } = useApp();
  const me = useCurrentMe();
  const { id } = useParams({ strict: false }) as { id: string };
  const unit = useQuery({
    queryKey: ["work-items", id, "unit"],
    queryFn: async () =>
      unwrap(await api.GET("/v1/work-items/{id}/unit", { params: { path: { id } } })),
  });
  const [selected, setSelected] = useState<string | null>(null);
  if (unit.error instanceof ApiError && unit.error.status === 404) {
    return (
      <>
        <PageHeader context={<Crumb />} title="Esta issue no está en Forge" />
        <Section title="Sesiones">
          <Empty
            message="Las issues entran cuando se usa IA en su rama."
            action={
              <Button asChild>
                <Link to="/work-items">Ver las issues</Link>
              </Button>
            }
          />
        </Section>
      </>
    );
  }
  if (unit.error) {
    return (
      <>
        <PageHeader context={<Crumb />} title="No se pudo cargar la issue" />
        <Section title="Sesiones">
          <LoadFailed what="los datos de la issue" onRetry={() => void unit.refetch()} />
        </Section>
      </>
    );
  }
  const sheet = unit.data;
  if (!sheet) {
    return (
      <>
        <PageHeader context={<Crumb />} title="Issue" />
        <Section title="Sesiones">
          <Loading />
        </Section>
      </>
    );
  }
  const chart = chartOf(sheet);
  const github = (
    <Button asChild>
      <a href={githubUrl(sheet)} target="_blank" rel="noreferrer">
        Ver en GitHub
        <ExternalLink aria-hidden />
      </a>
    </Button>
  );
  return (
    <>
      <PageHeader
        context={<Crumb>{sheetContext(sheet)}</Crumb>}
        title={sheet.title}
        actions={github}
      />
      <Columns
        aside={
          <>
            <VersusSection sheet={sheet} />
            <ModelsSection sheet={sheet} />
            <FactsSection sheet={sheet} />
          </>
        }
      >
        {chart ? (
          <ChartSection sheet={sheet} chart={chart} selected={selected} onSelect={setSelected} />
        ) : null}
        <SessionsSection
          sheet={sheet}
          manager={isManager(me)}
          selected={selected}
          onSelect={setSelected}
        />
      </Columns>
    </>
  );
}

const CHART = 132;

/** Las piezas de un hito: hueco (PR lista), raya (revisión), cuadro rojo (CI) y punto (merge). */
const GLYPH: Record<ChartEvent["kind"], string> = {
  ready: "size-2.5 rounded-full shadow-[inset_0_0_0_2px_var(--ink)]",
  review: "h-2.5 w-0.5 bg-ink",
  ci: "size-2 bg-red-pencil",
  merge: "size-2.5 rounded-full bg-ink",
};

/**
 * Un día por columna y una barra por sesión, que se elige aquí o en la tabla. Los hitos se marcan
 * bajo su día y se leen en la lista de debajo: así no se montan unos sobre otros.
 */
function ChartSection(props: {
  sheet: WorkUnitSheet;
  chart: Chart;
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const { chart, sheet } = props;
  const n = chart.days.length;
  const columns = { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` };
  const every = Math.ceil(n / 12);
  const open = sheet.state === "open";
  return (
    <Section
      title="Día a día"
      aside={
        chart.bars.some((b) => b.highContext) ? (
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="h-3 w-1.5 rounded-[1px] bg-red-pencil" />
            contexto por encima del 70&nbsp;%
          </span>
        ) : null
      }
    >
      <div data-chart className="grid" style={{ ...columns, height: CHART }}>
        {chart.days.map((d, i) => (
          <div
            key={d}
            className={cn(
              "flex items-end justify-center gap-0.5 border-b-2 border-ink px-px @xl:gap-[3px] @xl:px-1",
              weekdayIndex(d) >= 5 && "bg-track/50",
            )}
          >
            {chart.bars
              .filter((b) => b.index === i)
              .map((b) => {
                const on = props.selected === b.id;
                return (
                  <button
                    key={b.id}
                    type="button"
                    title={b.label}
                    aria-label={`Sesión del ${b.label}${b.highContext ? ", contexto por encima del 70 %" : ""}`}
                    aria-pressed={on}
                    onClick={() => props.onSelect(on ? null : b.id)}
                    className={cn(
                      "flex h-full max-w-4 min-w-0 flex-1 cursor-pointer items-end rounded-t-[2px]",
                      on ? "bg-highlighter" : "hover:bg-hover-veil",
                    )}
                  >
                    <span
                      className={cn(
                        "block w-full rounded-t-[2px]",
                        b.highContext ? "bg-red-pencil" : open ? "hatch-fine" : "bg-ink",
                      )}
                      style={{ height: Math.max(4, Math.round(b.height * (CHART - 4))) }}
                    />
                  </button>
                );
              })}
          </div>
        ))}
      </div>
      <div aria-hidden className="type-tick grid text-center text-graphite" style={columns}>
        {chart.days.map((d, i) => (
          <span key={d} className="flex min-w-0 flex-col items-center">
            <span className="flex h-4 items-center gap-1">
              {chart.events
                .filter((e) => e.index === i)
                .map((e) => (
                  <span key={e.kind + e.label} className={cn("block flex-none", GLYPH[e.kind])} />
                ))}
            </span>
            <span className="flex h-4 justify-center whitespace-nowrap">
              {i % every === 0 ? <DayTick day={d} first={i === 0} /> : null}
            </span>
          </span>
        ))}
      </div>
      {chart.events.length > 0 ? (
        <ul aria-label="Hitos" className="type-caption mt-3 flex flex-wrap gap-x-5 gap-y-1">
          {chart.events.map((e) => (
            <li key={`${e.kind}${e.index}${e.label}`} className="flex items-center gap-2">
              <span aria-hidden className={cn("block flex-none", GLYPH[e.kind])} />
              <span className={e.kind === "ci" ? "text-red-pencil" : undefined}>
                {e.label}, {e.when}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {sheet.note ? (
        <p className="handwritten type-caption mt-3 text-pretty">{noteText(sheet.note)}</p>
      ) : null}
    </Section>
  );
}

const MONTHS = "ene feb mar abr may jun jul ago sep oct nov dic".split(" ");
/** El número del día; el primero, con su mes. */
function DayTick(props: { day: IsoDay; first: boolean }) {
  const d = parseIsoDay(props.day);
  return (
    <>
      {d.day}
      {props.first ? <span className="hidden @xl:inline">&nbsp;{MONTHS[d.month - 1]}</span> : null}
    </>
  );
}

/** «Frente a una Feature normal»: cada medida y la de una issue normal de su tipo. */
function VersusSection(props: { sheet: WorkUnitSheet }) {
  const { sheet } = props;
  const rows = measureRows(sheet);
  const sample = sheet.measures.cost.normal;
  const reference = sheet.type !== null && sample.median !== null;
  return (
    <Section flush title={reference ? `Frente a una ${sheet.type} normal` : "Sus cifras"}>
      <Table aria-label="Medidas">
        {reference ? (
          <thead className="sr-only">
            <tr>
              <TableHead>Medida</TableHead>
              <TableHead>Esta issue</TableHead>
              <TableHead>Lo normal</TableHead>
            </tr>
          </thead>
        ) : null}
        <tbody>
          {rows.map((r) => (
            <TableRow key={r.key}>
              <TableCell className="py-2">{r.label}</TableCell>
              <TableCell num className={cn("py-2 font-strong", r.red && "text-red-pencil")}>
                {r.value}
              </TableCell>
              {reference ? (
                <TableCell num className="type-caption py-2 pl-0 text-graphite">
                  {r.normal ?? "—"}
                </TableCell>
              ) : null}
            </TableRow>
          ))}
        </tbody>
      </Table>
      {reference ? null : (
        <p className="type-caption px-4 pt-2 pb-2 text-graphite @xl:px-6">
          {sheet.type
            ? `Se comparará cuando haya 10 ${sheet.type} entregadas; van ${sample.sample}.`
            : "Ponle tipo en GitHub y Forge la comparará con las de su tipo."}
        </p>
      )}
    </Section>
  );
}

/** En qué modelos se fue el coste, y con qué esfuerzo. */
function ModelsSection(props: { sheet: WorkUnitSheet }) {
  const models = modelCosts(props.sheet.models);
  if (models.length === 0) return null;
  const ink = (key: string, i: number) => (key === "*" ? REST_INK : (INKS[i] ?? REST_INK));
  return (
    <Section title="Modelos">
      <span aria-hidden className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-[2px]">
        {models.map((m, i) => (
          <span
            key={m.key}
            className="h-full min-w-0.5"
            style={{ width: `${m.share * 100}%`, background: ink(m.key, i) }}
          />
        ))}
      </span>
      <ul className="mt-2.5 flex flex-col gap-1">
        {models.map((m, i) => (
          <li key={m.key} className="flex items-center gap-2">
            <span
              aria-hidden
              className="size-2.5 flex-none rounded-[2px]"
              style={{ background: ink(m.key, i) }}
            />
            <span className="min-w-0 flex-1 truncate">{m.name}</span>
            <span className="num text-graphite">{Math.round(m.share * 100)}&nbsp;%</span>
          </li>
        ))}
      </ul>
      <p className="type-caption mt-3 text-graphite">Esfuerzo: {effortText(props.sheet.models)}</p>
    </Section>
  );
}

/** Qué salió y a dónde se imputa. */
function FactsSection(props: { sheet: WorkUnitSheet }) {
  const { sheet } = props;
  const { outcome } = sheet;
  const facts: { label: string; value: ReactNode }[] = [
    ...placement(sheet),
    ...sheet.changeRequests.map((cr) => ({ label: `PR #${cr.number}`, value: prSize(cr) })),
    ...(outcome.ciRed
      ? [{ label: "CI", value: <span className="text-red-pencil">En rojo antes del merge</span> }]
      : []),
    ...(outcome.reopenings > 0
      ? [
          {
            label: "Reabierta",
            value: `${outcome.reopenings} ${outcome.reopenings === 1 ? "vez" : "veces"}`,
          },
        ]
      : []),
  ];
  return (
    <Section title="Datos">
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2">
        {facts.map((f) => (
          <div key={f.label} className="contents">
            <dt className="text-graphite">{f.label}</dt>
            <dd className="m-0 text-pretty break-words">{f.value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

/** Las sesiones por día, sincronizadas con el dibujo; la persona solo para managers. */
function SessionsSection(props: {
  sheet: WorkUnitSheet;
  manager: boolean;
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const { sheet, manager } = props;
  const sessions = sheet.sessions;
  if (sessions.length === 0) {
    return (
      <Section title="Sesiones">
        <Empty message="Aún no hay sesiones de IA en esta issue." />
      </Section>
    );
  }
  // Si todas son de la misma persona, en móvil no se repite en cada fila.
  const several = new Set(sessions.map((s) => s.person.name)).size > 1;
  return (
    <Section flush title={sessions.length === 1 ? "Una sesión" : `${sessions.length} sesiones`}>
      <Table aria-label="Sesiones">
        <thead>
          <tr>
            <TableHead>Día</TableHead>
            {manager ? <TableHead wide>Persona</TableHead> : null}
            <TableHead>Herramienta</TableHead>
            <TableHead num wide>
              Llamadas
            </TableHead>
            <TableHead num wide>
              Contexto
            </TableHead>
            <TableHead num>Coste</TableHead>
          </tr>
        </thead>
        <tbody>
          {sessions.map((s, i) => {
            const on = props.selected === s.id;
            const who = s.person.me ? "Tú" : (s.person.name ?? "Otra persona");
            return (
              <TableRow key={s.id} selected={on} className="relative">
                <TableCell className="whitespace-nowrap text-graphite">
                  <span className="@max-xl:hidden">{sessionDay(sessions, i)}</span>
                  <span className="@xl:hidden">
                    {sessionDay(sessions, i, formatShortWeekdayDay)}
                  </span>
                </TableCell>
                {manager ? <TableCell wide>{who}</TableCell> : null}
                <TableCell>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => props.onSelect(on ? null : s.id)}
                    className="cursor-pointer text-left after:absolute after:inset-0"
                  >
                    {toolName(s.toolKind)}
                  </button>
                  <span className="type-caption block text-graphite @xl:hidden">
                    {manager && several ? `${who}, ` : ""}
                    {sessionCalls(s)}, contexto {contextText(s)}
                  </span>
                </TableCell>
                <TableCell num wide>
                  {formatNumber(s.issueCalls)}
                </TableCell>
                <TableCell num wide className={cn(s.highContext && "font-strong text-red-pencil")}>
                  {contextText(s)}
                </TableCell>
                <TableCell num className="font-strong">
                  {formatEuros(s.issueCostEur)}
                </TableCell>
              </TableRow>
            );
          })}
        </tbody>
      </Table>
    </Section>
  );
}
