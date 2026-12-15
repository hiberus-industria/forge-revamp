import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { LoadFailed, PageHeader, Sheet, Sheets } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { cn } from "../lib/utils.ts";
import { formatLongDay, isoDay, madridDate } from "../locale.ts";
import { problemText } from "./catalog-queries.ts";
import {
  chargeCodeRow,
  defaultSince,
  deviceRows,
  devicesTitle,
  type HealthReport,
  healthHeadline,
  type ResyncProgress,
  type Row,
  resyncRow,
  serverRows,
  upToDateLine,
  versionRows,
  versionsTitle,
} from "./health-model.ts";
import { toolName } from "./timesheet-model.ts";

const HEALTH_QUERY = ["admin", "health"] as const;

/** Lista en la rejilla de tres columnas (DESIGN.md › Layout): qué es · su estado · la nota al margen. */
const ROW =
  "grid grid-cols-[minmax(220px,280px)_minmax(0,1fr)_minmax(180px,240px)] items-baseline gap-x-6 gap-y-1 border-b border-rule py-3 last:border-b-0 @max-[760px]:grid-cols-1";

/**
 * Salud (D105, visual-direction § Salud): ¿estamos perdiendo datos? Versiones por revisar,
 * relecturas, dispositivos con problemas, issues con una tarea que no vale y servidor. Solo escribe
 * la relectura.
 */
export function HealthScreen() {
  const { api } = useApp();
  const health = useQuery({
    queryKey: HEALTH_QUERY,
    queryFn: async () => unwrap(await api.GET("/v1/admin/health")),
    refetchInterval: 60_000,
  });
  const now = new Date();
  const context = `Salud, ${formatLongDay(isoDay(madridDate(now)))}`;
  if (health.error) {
    return (
      <>
        <PageHeader context={context} title="Salud" />
        <Sheet title="Salud">
          <LoadFailed what="los datos de Salud" onRetry={() => void health.refetch()} />
        </Sheet>
      </>
    );
  }
  if (!health.data) {
    return (
      <>
        <PageHeader context={context} title="Salud" />
        <p className="text-graphite">Cargando…</p>
      </>
    );
  }
  const h = health.data;
  const headline = healthHeadline(h, now);
  return (
    <>
      <PageHeader context={context} title={headline.title} lead={headline.lead} />
      <Sheets>
        <VersionsSheet report={h} />
        <ResyncSheet report={h} now={now} />
        <Sheet title={devicesTitle(h.devices)}>
          {h.devices.length > 0 ? (
            <Rows label={devicesTitle(h.devices)} rows={deviceRows(h.devices)} />
          ) : (
            <p className="text-graphite">Todos envían.</p>
          )}
        </Sheet>
        {h.chargeCodeIssues.length > 0 ? (
          <Sheet
            title={`${h.chargeCodeIssues.length} ${h.chargeCodeIssues.length === 1 ? "issue" : "issues"} con una tarea de Redmine que no vale`}
          >
            <Rows
              label="Issues con una tarea que no vale"
              rows={h.chargeCodeIssues.map(chargeCodeRow)}
            />
          </Sheet>
        ) : null}
        <Sheet title="Servidor">
          <Rows label="Servidor" rows={serverRows(h.server, now)} />
        </Sheet>
      </Sheets>
    </>
  );
}

function VersionsSheet(props: { report: HealthReport }) {
  const rows = versionRows(props.report.versions);
  const paused = props.report.versions.filter((v) => v.state === "paused").length;
  const upToDate = upToDateLine(props.report.versions);
  return (
    <Sheet
      title={versionsTitle(props.report.versions)}
      aside={paused > 0 ? <span className="pencil-red">{paused} en pausa</span> : undefined}
    >
      {rows.length > 0 ? <Rows label={versionsTitle(props.report.versions)} rows={rows} /> : null}
      <p className={cn("type-caption text-graphite", rows.length > 0 && "mt-3")}>
        {upToDate ?? "Aún no hay ninguna herramienta de IA en uso."}
      </p>
    </Sheet>
  );
}

function Rows(props: { label: string; rows: readonly Row[] }) {
  return (
    <ul aria-label={props.label} className="flex flex-col">
      {props.rows.map((r) => (
        <li key={r.key} className={ROW}>
          <span className="flex min-w-0 flex-col">
            {r.link?.to === "/work-items/$id" ? (
              <Link
                to="/work-items/$id"
                params={{ id: r.link.id }}
                className="mono underline underline-offset-3"
              >
                {r.name}
              </Link>
            ) : (
              <span>{r.name}</span>
            )}
            <span className="type-caption text-graphite">{r.meta}</span>
          </span>
          <span className={cn(r.problem && "pencil-red")}>{r.state}</span>
          <span className={cn("type-caption", r.noteProblem ? "pencil-red" : "pencil")}>
            {r.link?.to === "/catalog" ? (
              <Link to="/catalog" className="underline underline-offset-3">
                {r.note}
              </Link>
            ) : (
              r.note
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

// ---- Relecturas (D104, D170)

const FIELD = "h-10 w-full min-w-0 rounded-md bg-paper px-3 shadow-[inset_0_0_0_1px_var(--rule)]";

function ResyncSheet(props: { report: HealthReport; now: Date }) {
  const [asking, setAsking] = useState(false);
  const [asked, setAsked] = useState<string | null>(null);
  return (
    <Sheet
      title="Relecturas"
      aside={
        <Button
          onClick={() => {
            setAsking((a) => !a);
            setAsked(null);
          }}
        >
          {asking ? "Cerrar" : "Pedir relectura"}
        </Button>
      }
    >
      {asking ? (
        <ResyncForm
          report={props.report}
          onDone={(r) => {
            setAsking(false);
            setAsked(r.id);
          }}
        />
      ) : null}
      <div role="status" aria-live="polite">
        {asked ? (
          <p className="mb-4 rounded-sm bg-highlighter-soft px-3 py-2">
            Relectura pedida. Llega a cada dispositivo con su próximo envío.
          </p>
        ) : null}
      </div>
      {props.report.resyncs.length > 0 ? (
        <Rows label="Relecturas" rows={props.report.resyncs.map((r) => resyncRow(r, props.now))} />
      ) : (
        <p className="text-graphite">
          Ninguna todavía. Se piden cuando se arregla un recolector que leyó mal: los dispositivos
          vuelven a leer desde una fecha sin duplicar nada.
        </p>
      )}
    </Sheet>
  );
}

function ResyncForm(props: { report: HealthReport; onDone: (r: ResyncProgress) => void }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const id = useId();
  const tools = props.report.rereadableTools;
  const [toolKind, setToolKind] = useState(tools[0] ?? "");
  const [version, setVersion] = useState("");
  const [since, setSince] = useState(() => defaultSince(new Date()));
  const [minCli, setMinCli] = useState(props.report.minCliVersion);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const versions = props.report.versions
    .filter((v) => v.toolKind === toolKind && v.harnessVersion)
    .map((v) => v.harnessVersion as string);
  const ask = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.POST("/v1/admin/resync-requests", {
          body: {
            toolKind,
            toolVersion: version.trim() || null,
            since,
            minCliVersion: minCli.trim(),
            reason: reason.trim(),
          },
        }),
      ),
    onSuccess: async (created) => {
      props.onDone(created);
      await Promise.all(
        [HEALTH_QUERY, ["me"]].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey: [...queryKey] }),
        ),
      );
    },
    onError: (e) => setError(problemText(e, "No se pudo pedir la relectura.")),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) return setError("Falta qué se arregla.");
    if (!/^\d+\.\d+\.\d+$/.test(minCli.trim()))
      return setError("Forge mínimo es una versión como 0.3.0.");
    setError(null);
    ask.mutate();
  };
  return (
    <form
      onSubmit={submit}
      aria-label="Pedir relectura"
      className="mb-6 grid grid-cols-[repeat(4,minmax(0,1fr))] items-end gap-x-4 gap-y-3 rounded-md bg-paper p-4 @max-[760px]:grid-cols-1"
    >
      <label className="type-caption flex flex-col gap-1 text-graphite" htmlFor={`${id}-tool`}>
        Herramienta
        <select
          id={`${id}-tool`}
          className={cn(FIELD, "bg-sheet text-ink")}
          value={toolKind}
          onChange={(e) => setToolKind(e.target.value)}
        >
          {tools.map((t) => (
            <option key={t} value={t}>
              {toolName(t)}
            </option>
          ))}
          <option value="copilot_vscode" disabled>
            {toolName("copilot_vscode")} (no se puede)
          </option>
        </select>
      </label>
      <label className="type-caption flex flex-col gap-1 text-graphite" htmlFor={`${id}-version`}>
        Versión
        <input
          id={`${id}-version`}
          className={cn(FIELD, "mono bg-sheet text-ink")}
          value={version}
          onChange={(e) => setVersion(e.target.value)}
          placeholder="Todas"
          list={`${id}-versions`}
          autoComplete="off"
        />
        <datalist id={`${id}-versions`}>
          {versions.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
      </label>
      <label className="type-caption flex flex-col gap-1 text-graphite" htmlFor={`${id}-since`}>
        Desde
        <input
          id={`${id}-since`}
          type="date"
          className={cn(FIELD, "bg-sheet text-ink")}
          value={since}
          onChange={(e) => setSince(e.target.value)}
          required
        />
      </label>
      <label className="type-caption flex flex-col gap-1 text-graphite" htmlFor={`${id}-cli`}>
        Forge mínimo
        <input
          id={`${id}-cli`}
          className={cn(FIELD, "mono bg-sheet text-ink")}
          value={minCli}
          onChange={(e) => setMinCli(e.target.value)}
          autoComplete="off"
        />
      </label>
      <label
        className="type-caption col-span-3 flex flex-col gap-1 text-graphite @max-[760px]:col-span-1"
        htmlFor={`${id}-reason`}
      >
        Qué se arregla
        <input
          id={`${id}-reason`}
          className={cn(FIELD, "bg-sheet text-ink")}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          autoComplete="off"
        />
      </label>
      <Button type="submit" variant="primary" disabled={ask.isPending || !toolKind}>
        Pedir
      </Button>
      {error ? (
        <p role="alert" className="pencil-red col-span-4 @max-[760px]:col-span-1">
          {error}
        </p>
      ) : null}
    </form>
  );
}
