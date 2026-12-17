import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { ApiError, unwrap } from "../api/client.ts";
import { useApp, useCurrentMe } from "../app-context.tsx";
import { EmptyState, LoadFailed, PageHeader, Sheet, Sheets } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { isManager } from "../layout/navigation.ts";
import { cn } from "../lib/utils.ts";
import { formatEuros, formatNumber, type IsoDay, parseIsoDay, weekdayIndex } from "../locale.ts";
import { toolName } from "./timesheet-model.ts";
import {
  type Chart,
  type ChartEvent,
  chart as chartOf,
  chartTitle,
  crumb,
  githubUrl,
  hoursFigure,
  MEASURE_FORMAT,
  type Measured,
  measureBar,
  modelLabel,
  normalText,
  prSize,
  sessionCalls,
  sessionDay,
  sheetLead,
  sheetMeta,
  type WorkUnitSheet,
} from "./work-item-model.ts";
import { noteText, timesNormal } from "./work-unit-text.ts";

/**
 * Ficha de la issue (D91, visual-direction § Ficha de la issue): cuánto costó, cómo se trabajó y qué
 * salió, frente a lo normal de su tipo. La columna Persona y los nombres, solo para managers (D92).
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
  if (unit.error instanceof ApiError && unit.error.status === 404) return <NotFound />;
  if (unit.error) {
    return (
      <>
        <PageHeader context="Issues" title="No se pudo cargar la issue." />
        <Sheet title="Sesiones e hitos">
          <LoadFailed what="la ficha" onRetry={() => void unit.refetch()} />
        </Sheet>
      </>
    );
  }
  const sheet = unit.data;
  if (!sheet) {
    return (
      <>
        <PageHeader context="Issues" title="Cargando la issue…" />
        <Sheet title="Sesiones e hitos">
          <p className="text-graphite">Cargando…</p>
        </Sheet>
      </>
    );
  }
  const chart = chartOf(sheet);
  const current = selected ?? sheet.sessions.find((s) => s.highContext)?.id ?? null;
  return (
    <>
      <PageHeader context={crumb(sheet)} title={sheet.title} lead={sheetLead(sheet)} />
      <p className="type-caption -mt-5 mb-8 flex flex-wrap gap-x-4 gap-y-1 text-graphite">
        {sheetMeta(sheet).map((m) => (
          <span key={m}>{m}</span>
        ))}
        <a href={githubUrl(sheet)} target="_blank" rel="noreferrer" className="text-ink">
          Ver en GitHub
        </a>
      </p>
      <Sheets>
        {chart ? (
          <ChartSheet sheet={sheet} chart={chart} selected={current} onSelect={setSelected} />
        ) : (
          <Sheet title="Sesiones e hitos">
            <EmptyState
              message="No hay sesiones ni hitos que dibujar."
              why="La ficha se llena cuando Forge enlaza usos de IA y la PR de la issue."
            />
          </Sheet>
        )}
        <VersusSheet sheet={sheet} />
        <SessionsSheet
          sheet={sheet}
          manager={isManager(me)}
          selected={current}
          onSelect={setSelected}
        />
      </Sheets>
    </>
  );
}

function NotFound() {
  return (
    <>
      <PageHeader context="Issues" title="Esta issue no está en Forge." />
      <Sheet title="Sesiones e hitos">
        <EmptyState
          message="Forge no tiene usos de IA ni PR de esta issue."
          why="Las issues entran cuando se usa IA en su rama. Puede que el enlace esté mal copiado."
          action={
            <Button asChild>
              <Link to="/work-items">Ver las issues</Link>
            </Button>
          }
        />
      </Sheet>
    </>
  );
}

const CHART = 220;
const BASE = 72;
const MAX_BAR = 130;

/** «Sesiones e hitos»: el trazo grande, un día por columna, con la nota de la semana al margen. */
function ChartSheet(props: {
  sheet: WorkUnitSheet;
  chart: Chart;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const { chart, sheet } = props;
  const n = chart.days.length;
  const x = (i: number) => `${(i / n) * 100}%`;
  const mid = (i: number) => `${((i + 0.5) / n) * 100}%`;
  const done = sheet.state !== "open";
  const every = n > 21 ? 7 : n > 10 ? 2 : 1;
  return (
    <Sheet title={chartTitle(chart)}>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(180px,240px)] gap-x-8 @max-[760px]:grid-cols-1">
        <div className="min-w-0">
          <div aria-hidden className="relative h-7 border-b border-rule">
            {chart.days.map((d, i) =>
              i % every === 0 ? (
                <span
                  key={d}
                  className="type-caption absolute bottom-1 -translate-x-1/2 whitespace-nowrap text-graphite"
                  style={{ left: mid(i) }}
                >
                  <span className="@max-[760px]:hidden">{dayShort(d)} </span>
                  {parseIsoDay(d).day}
                </span>
              ) : null,
            )}
          </div>
          <div className="relative" style={{ height: CHART }}>
            {chart.days.map((d, i) =>
              weekdayIndex(d) >= 5 ? (
                <span
                  key={`w${d}`}
                  aria-hidden
                  className="absolute top-0 bg-rule opacity-20"
                  style={{ left: x(i), width: `${100 / n}%`, bottom: BASE }}
                />
              ) : null,
            )}
            {chart.band ? (
              <>
                <span
                  aria-hidden
                  className="absolute h-[18px] rounded-[2px] bg-graphite/20"
                  style={{
                    bottom: BASE - 8,
                    left: x(chart.band.from),
                    width: `${((chart.band.to + 1 - chart.band.from) / n) * 100}%`,
                  }}
                />
                <span
                  className="pencil type-caption absolute -translate-x-full whitespace-nowrap @max-[760px]:hidden"
                  style={{ bottom: BASE - 32, left: x(chart.band.to + 1) }}
                >
                  lo normal
                </span>
              </>
            ) : null}
            <span
              aria-hidden
              className={cn(
                "absolute left-0 h-0.5",
                done
                  ? "bg-ink"
                  : "bg-[repeating-linear-gradient(90deg,var(--graphite)_0_4px,transparent_4px_7px)]",
              )}
              style={{ bottom: BASE, width: x(chart.end + 1) }}
            />
            {chart.bars.map((b) => (
              <button
                key={b.id}
                type="button"
                aria-label={`Sesión del ${b.label}${b.highContext ? ", contexto por encima del 70 %" : ""}`}
                aria-pressed={props.selected === b.id}
                onClick={() => props.onSelect(b.id)}
                className={cn(
                  "absolute w-4 cursor-pointer rounded-[2px] p-0",
                  b.highContext ? "bg-red-pencil" : done ? "bg-ink" : "bg-graphite",
                  props.selected === b.id &&
                    "shadow-[0_0_0_3px_var(--sheet),0_0_0_6px_var(--highlighter)]",
                )}
                style={{
                  bottom: BASE + 1,
                  left: `calc(${mid(b.index)} + ${b.stack * 22 - 8}px)`,
                  height: Math.max(8, Math.round(b.height * MAX_BAR)),
                }}
              />
            ))}
            {eventsByDay(chart.events).map((list) =>
              list.map((e, k) => (
                <EventMark key={`${e.index}-${e.label}`} event={e} row={k} mid={mid(e.index)} />
              )),
            )}
          </div>
        </div>
        <p className="pencil type-caption pt-9 @max-[760px]:pt-2">
          {sheet.note ? noteText(sheet.note) : null}
        </p>
      </div>
    </Sheet>
  );
}

const DAYS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];
const dayShort = (d: IsoDay): string => DAYS[weekdayIndex(d)] ?? "";

/** Los hitos de cada día, para rotularlos uno debajo de otro. */
const eventsByDay = (events: readonly ChartEvent[]): ChartEvent[][] => {
  const byDay = new Map<number, ChartEvent[]>();
  for (const e of events) byDay.set(e.index, [...(byDay.get(e.index) ?? []), e]);
  return [...byDay.values()];
};

/** Un hito bajo la línea base, rotulado (PR lista, revisiones, CI en rojo y merge). */
function EventMark(props: { event: ChartEvent; row: number; mid: string }) {
  const { kind, label } = props.event;
  const glyph =
    kind === "merge" ? (
      <span
        className="absolute size-3.5 rounded-full bg-ink"
        style={{ bottom: BASE - 6, left: `calc(${props.mid} + 14px)` }}
      />
    ) : kind === "ci" ? (
      <span
        className="absolute size-2 bg-red-pencil"
        style={{ bottom: BASE - 14, left: `calc(${props.mid} - 4px)` }}
      />
    ) : (
      <span
        className={cn("absolute h-2.5 w-0.5", kind === "ready" ? "bg-ink" : "bg-graphite")}
        style={{ bottom: BASE - 12, left: `calc(${props.mid} - 1px)` }}
      />
    );
  return (
    <>
      {glyph}
      <span
        className={cn(
          "pencil type-caption absolute whitespace-nowrap @max-[760px]:hidden",
          kind === "ci" && "text-red-pencil",
        )}
        style={{ top: CHART - BASE + 14 + props.row * 20, left: `calc(${props.mid} - 4px)` }}
      >
        {label}
      </span>
    </>
  );
}

/** «Frente a una Feature normal»: cuatro cifras grandes y, después, cómo se trabajó y qué salió. */
function VersusSheet(props: { sheet: WorkUnitSheet }) {
  const { sheet } = props;
  const m = sheet.measures;
  const reference = sheet.type !== null && m.cost.normal.median !== null;
  const hours = hoursFigure(sheet.hours);
  const figures: { label: string; value: string; sub: string; red: boolean }[] = [
    {
      label: "Coste de IA",
      value: formatEuros(sheet.costEur),
      sub:
        sheet.expensive && sheet.timesNormal !== null
          ? `${normalText("cost", m.cost)}, ${timesNormal(sheet.timesNormal)}`
          : normalText("cost", m.cost),
      red: m.cost.red,
    },
    {
      label: "De la rama al merge",
      value:
        m.durationDays.value === null
          ? "Sin merge"
          : MEASURE_FORMAT.durationDays(m.durationDays.value),
      sub: normalText("durationDays", m.durationDays),
      red: m.durationDays.red,
    },
    {
      label: "Rondas de revisión",
      value:
        m.reviewRounds.value === null ? "—" : MEASURE_FORMAT.reviewRounds(m.reviewRounds.value),
      sub: normalText("reviewRounds", m.reviewRounds),
      red: m.reviewRounds.red,
    },
    { label: "Horas en Redmine", ...hours },
  ];
  const mix = sheet.models;
  const total = mix.reduce((a, x) => a + Number(x.costEur), 0);
  return (
    <Sheet title={reference ? `Frente a una ${sheet.type} normal` : "Cómo se trabajó y qué salió"}>
      {reference ? null : (
        <div className="mb-6">
          {sheet.type ? (
            <EmptyState
              message="Aún no hay con qué comparar esta issue."
              why={`El equipo lleva ${m.cost.normal.sample} ${sheet.type} entregadas; hacen falta 10.`}
            />
          ) : (
            <EmptyState
              message="Esta issue no tiene tipo."
              why="Ponle tipo en GitHub y Forge la comparará con las de su tipo."
              action={
                <Button asChild>
                  <a href={githubUrl(sheet)} target="_blank" rel="noreferrer">
                    Abrir la issue en GitHub
                  </a>
                </Button>
              }
            />
          )}
        </div>
      )}
      <div className="mb-6 flex flex-wrap gap-x-10 gap-y-6">
        {figures.map((f) => (
          <div key={f.label} className="flex min-w-0 flex-[1_1_160px] flex-col">
            <span className="type-caption text-graphite">{f.label}</span>
            <span className={cn("type-figure num text-left", f.red && "text-red-pencil")}>
              {f.value}
            </span>
            <span className="type-caption text-graphite">{f.sub}</span>
          </div>
        ))}
      </div>
      <table className="w-full border-collapse text-left [&_tbody:last-child_tr:last-child>*]:border-b-0">
        <caption className="sr-only">Cómo se trabajó y qué salió</caption>
        <tbody>
          <FactGroup label="Cómo se trabajó" />
          <MeasureRow label="Contexto máximo" k="peakContextPct" m={m.peakContextPct} />
          <MeasureRow label="Turnos de la persona" k="userTurns" m={m.userTurns} />
          <FactRow label="Modelo y esfuerzo">
            {mix.length === 0 ? (
              <span className="text-graphite">Sin datos</span>
            ) : (
              <span className="flex w-full flex-col gap-2">
                <span aria-hidden className="flex h-2 w-full overflow-hidden rounded-[2px] bg-rule">
                  {mix.map((x, i) => (
                    <span
                      key={`${x.modelId}-${x.effort}`}
                      className="h-full"
                      style={{
                        width: `${total > 0 ? (Number(x.costEur) / total) * 100 : 0}%`,
                        background: INKS[Math.min(i, INKS.length - 1)],
                      }}
                    />
                  ))}
                </span>
                <span className="type-caption flex flex-wrap gap-x-4 text-graphite">
                  {mix.map((x) => (
                    <span key={`${x.modelId}-${x.effort}`}>
                      {modelLabel(x)} <span className="num ink">{formatEuros(x.costEur)}</span>
                    </span>
                  ))}
                </span>
              </span>
            )}
          </FactRow>
          <MeasureRow label="Caché" k="cacheRate" m={m.cacheRate} />
          <MeasureRow label="Subagentes" k="subagentShare" m={m.subagentShare} />
          <FactRow label="Compactaciones">
            <span className="num">{formatNumber(sheet.work.compactions)}</span>
          </FactRow>
        </tbody>
        <tbody>
          <FactGroup label="Qué salió" />
          {sheet.changeRequests.length === 0 ? (
            <FactRow label="Pull request">
              <span className="text-graphite">Sin PR</span>
            </FactRow>
          ) : (
            sheet.changeRequests.map((cr) => (
              <FactRow
                key={`${cr.repository}#${cr.number}`}
                label="Pull request"
                sub={`${cr.repository.split("/").pop()} #${cr.number}`}
              >
                <span className="num text-left">{prSize(cr)}</span>
              </FactRow>
            ))
          )}
          <MeasureRow label="De lista a merge" k="readyToMergeHours" m={m.readyToMergeHours} />
          <FactRow label="CI en rojo antes del merge">
            <span className={sheet.outcome.ciRed ? "text-red-pencil" : undefined}>
              {sheet.outcome.ciRed ? "Sí" : "No"}
            </span>
          </FactRow>
          <FactRow label="Reabierta">
            {sheet.outcome.reopenings === 0
              ? "No"
              : `${sheet.outcome.reopenings} ${sheet.outcome.reopenings === 1 ? "vez" : "veces"}`}
          </FactRow>
        </tbody>
      </table>
    </Sheet>
  );
}

/** Tintas para repartir el coste por modelo (DESIGN.md › Colors: nunca un color por categoría). */
const INKS = [
  "var(--ink)",
  "color-mix(in srgb, var(--ink) 62%, transparent)",
  "color-mix(in srgb, var(--ink) 34%, transparent)",
  "var(--graphite)",
];

function FactGroup(props: { label: string }) {
  return (
    <tr>
      <th scope="colgroup" colSpan={3} className="border-b border-ink pt-4 pb-2 font-strong">
        {props.label}
      </th>
    </tr>
  );
}

const FACT = "border-b border-rule py-3.5 pr-4 align-middle last:pr-0";

function FactRow(props: { label: string; sub?: string; normal?: string; children: ReactNode }) {
  return (
    <tr className="@max-[760px]:flex @max-[760px]:flex-col">
      <th
        scope="row"
        className={cn(
          FACT,
          "w-[220px] font-normal @max-[760px]:w-auto @max-[760px]:border-b-0 @max-[760px]:pb-1",
        )}
      >
        <span className="flex flex-col">
          {props.label}
          {props.sub ? <span className="type-caption mono text-graphite">{props.sub}</span> : null}
        </span>
      </th>
      <td className={cn(FACT, "@max-[760px]:border-b-0 @max-[760px]:py-1")}>
        <span className="flex min-w-0 items-center gap-4">{props.children}</span>
      </td>
      <td
        className={cn(
          FACT,
          "type-caption num w-[140px] text-graphite @max-[760px]:w-auto @max-[760px]:pt-1 @max-[760px]:text-left",
        )}
      >
        {props.normal ?? ""}
      </td>
    </tr>
  );
}

/** Una medida con su barra y una raya en lo normal; en rojo solo lo que pasa el umbral (11 § 3). */
function MeasureRow(props: { label: string; k: keyof WorkUnitSheet["measures"]; m: Measured }) {
  const { m, k } = props;
  const bar = measureBar(m);
  return (
    <FactRow label={props.label} normal={normalText(k, m, "normal")}>
      <span className={cn("num w-24 flex-none text-left font-strong", m.red && "text-red-pencil")}>
        {m.value === null ? "—" : MEASURE_FORMAT[k](m.value)}
      </span>
      {bar ? (
        <span aria-hidden className="relative h-2 min-w-[60px] flex-1 rounded-[2px] bg-rule">
          <span
            className={cn(
              "absolute inset-y-0 left-0 rounded-[2px]",
              m.red ? "bg-red-pencil" : "bg-ink",
            )}
            style={{ width: `${bar.value * 100}%` }}
          />
          <span
            className="absolute -top-1 -bottom-1 w-0.5 bg-graphite"
            style={{ left: `${bar.normal * 100}%` }}
          />
        </span>
      ) : null}
    </FactRow>
  );
}

/** «Sesiones»: tabla por día, sincronizada con el trazo; la Persona solo para managers. */
function SessionsSheet(props: {
  sheet: WorkUnitSheet;
  manager: boolean;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const { sheet, manager } = props;
  const sessions = sheet.sessions;
  if (sessions.length === 0) {
    return (
      <Sheet title="Sesiones">
        <EmptyState message="Aún no hay sesiones de IA en esta issue." />
      </Sheet>
    );
  }
  const CELL = "border-b border-rule py-3.5 pr-4 align-baseline last:pr-0";
  const SECONDARY = "@max-[760px]:hidden";
  return (
    <Sheet title="Sesiones">
      <table className="w-full border-collapse text-left [&_tbody_tr:last-child>td]:border-b-0">
        <thead className="type-caption text-graphite">
          <tr>
            <th scope="col" className={cn(CELL, "py-2 font-normal")}>
              Día
            </th>
            {manager ? (
              <th scope="col" className={cn(CELL, SECONDARY, "py-2 font-normal")}>
                Persona
              </th>
            ) : null}
            <th scope="col" className={cn(CELL, "py-2 font-normal")}>
              Herramienta
            </th>
            <th scope="col" className={cn(CELL, SECONDARY, "num py-2 font-normal")}>
              Turnos
            </th>
            <th scope="col" className={cn(CELL, SECONDARY, "num py-2 font-normal")}>
              Contexto
            </th>
            <th scope="col" className={cn(CELL, "num py-2 font-normal")}>
              Coste
            </th>
          </tr>
        </thead>
        <tbody>
          {sessions.map((s, i) => {
            const on = props.selected === s.id;
            return (
              <tr key={s.id} className={cn(on && "bg-highlighter-soft")}>
                <td className={cn(CELL, "type-caption whitespace-nowrap text-graphite")}>
                  {sessionDay(sessions, i)}
                </td>
                {manager ? (
                  <td className={cn(CELL, SECONDARY, "type-caption text-graphite")}>
                    {s.person.me ? "Tú" : (s.person.name ?? "Otra persona")}
                  </td>
                ) : null}
                <td className={CELL}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => props.onSelect(s.id)}
                    className="flex cursor-pointer flex-col text-left"
                  >
                    {toolName(s.toolKind)}
                    <span className="type-caption text-graphite">{sessionCalls(s)}</span>
                  </button>
                </td>
                <td className={cn(CELL, SECONDARY, "num")}>{formatNumber(s.userTurns)}</td>
                <td
                  className={cn(
                    CELL,
                    SECONDARY,
                    "num",
                    s.highContext ? "font-strong text-red-pencil" : "text-graphite",
                  )}
                >
                  {s.peakContextPct === null ? "—" : `${Math.round(s.peakContextPct)}\u00a0%`}
                </td>
                <td className={cn(CELL, "num")}>{formatEuros(s.issueCostEur)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Sheet>
  );
}
