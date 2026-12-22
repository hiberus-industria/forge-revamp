import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { List, ListRow } from "../components/list.tsx";
import {
  Columns,
  INSET,
  LoadFailed,
  Loading,
  Notice,
  PageHeader,
  Section,
  Status,
} from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { Field, Input } from "../components/ui/input.tsx";
import { NativeSelect } from "../components/ui/native-select.tsx";
import { cn } from "../lib/utils.ts";
import { formatDayTitle, isoDay, madridDate } from "../locale.ts";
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

/**
 * Salud (D105, visual-direction § Salud): ¿estamos perdiendo datos? Lo que hay que arreglar
 * (versiones, dispositivos, issues con una tarea que no vale) y las relecturas; al lado, el servidor.
 */
export function HealthScreen() {
  const { api } = useApp();
  const health = useQuery({
    queryKey: HEALTH_QUERY,
    queryFn: async () => unwrap(await api.GET("/v1/admin/health")),
    refetchInterval: 60_000,
  });
  const now = new Date();
  const h = health.data;
  const context = formatDayTitle(isoDay(madridDate(now)));
  if (!h) {
    return (
      <>
        <PageHeader context={context} title="Salud" />
        <Section title="Salud">
          {health.error ? (
            <LoadFailed what="los datos de Salud" onRetry={() => void health.refetch()} />
          ) : (
            <Loading />
          )}
        </Section>
      </>
    );
  }
  const headline = healthHeadline(h, now);
  const versions = versionRows(h.versions);
  const devices = deviceRows(h.devices);
  return (
    <>
      <PageHeader context={context} title={headline.title} lead={headline.lead} />
      <Columns aside={<ServerSection rows={serverRows(h.server, now)} versions={h.versions} />}>
        {versions.length > 0 ? (
          <Section flush title={versionsTitle(h.versions)}>
            <Rows label={versionsTitle(h.versions)} rows={versions} />
          </Section>
        ) : null}
        {devices.length > 0 ? (
          <Section flush title={devicesTitle(h.devices)}>
            <Rows label={devicesTitle(h.devices)} rows={devices} />
          </Section>
        ) : null}
        {h.chargeCodeIssues.length > 0 ? (
          <Section flush title="Issues que no se imputan">
            <Rows label="Issues que no se imputan" rows={h.chargeCodeIssues.map(chargeCodeRow)} />
          </Section>
        ) : null}
        <ResyncSection report={h} now={now} />
      </Columns>
    </>
  );
}

/** Qué es, su estado y qué pasa. */
function Rows(props: { label: string; rows: readonly Row[] }) {
  return (
    <List label={props.label} columns="minmax(0, 1.1fr) minmax(0, 1fr)">
      {props.rows.map((r) => (
        <ListRow key={r.key}>
          <span className="min-w-0">
            {r.link?.to === "/work-items/$id" ? (
              <Link to="/work-items/$id" params={{ id: r.link.id }} className="link break-words">
                {r.name}
              </Link>
            ) : (
              <span className="break-words">{r.name}</span>
            )}
            <span className="type-caption block text-pretty text-graphite">{r.meta}</span>
          </span>
          <Status tone={r.problem ? "bad" : "quiet"}>
            {r.state}
            {r.note ? (
              <span
                className={cn(
                  "type-caption block text-pretty",
                  r.problem && r.noteProblem ? "text-red-pencil" : "text-graphite",
                )}
              >
                {r.note}
              </span>
            ) : null}
          </Status>
        </ListRow>
      ))}
    </List>
  );
}

/** El servidor, trabajo a trabajo, y las herramientas que se leen bien. */
function ServerSection(props: { rows: readonly Row[]; versions: HealthReport["versions"] }) {
  const upToDate = upToDateLine(props.versions);
  return (
    <>
      <Section title="Servidor">
        <ul aria-label="Servidor" className="flex flex-col gap-2.5">
          {[...props.rows]
            .sort((a, b) => Number(b.problem) - Number(a.problem))
            .map((r) => (
              <li key={r.key}>
                <Status tone={r.problem ? "bad" : r.note ? "quiet" : "good"}>
                  <span className="text-ink">{r.name}</span>
                  <span
                    className={cn(
                      "type-caption block text-pretty",
                      r.problem ? "text-red-pencil" : "text-graphite",
                    )}
                  >
                    {r.problem || r.note ? r.state : r.meta}
                    {r.link?.to === "/catalog" ? (
                      <>
                        {". "}
                        <Link to="/catalog" className="link">
                          {r.note}
                        </Link>
                      </>
                    ) : null}
                  </span>
                </Status>
              </li>
            ))}
        </ul>
      </Section>
      {upToDate ? (
        <Section title="Se leen bien">
          <p className="type-caption text-graphite">{upToDate.replace(/^Al día: /, "")}</p>
        </Section>
      ) : null}
    </>
  );
}

// ---- Relecturas (D104, D170)

function ResyncSection(props: { report: HealthReport; now: Date }) {
  const [asking, setAsking] = useState(false);
  const [asked, setAsked] = useState(false);
  const { resyncs } = props.report;
  return (
    <Section
      flush
      title="Relecturas"
      aside={
        asking ? null : (
          <Button
            onClick={() => {
              setAsking(true);
              setAsked(false);
            }}
          >
            Pedir relectura
          </Button>
        )
      }
    >
      {asking ? (
        <ResyncForm
          report={props.report}
          onCancel={() => setAsking(false)}
          onDone={() => {
            setAsking(false);
            setAsked(true);
          }}
        />
      ) : null}
      {asked ? (
        <div className={cn(INSET, "pb-3")}>
          <Notice>Relectura pedida. Llega a cada dispositivo con su próximo envío.</Notice>
        </div>
      ) : null}
      {resyncs.length > 0 ? (
        <Rows label="Relecturas" rows={resyncs.map((r) => resyncRow(r, props.now))} />
      ) : asking ? null : (
        <p className={cn(INSET, "pb-3 text-graphite")}>
          Si un recolector leyó mal, los dispositivos vuelven a leer sin duplicar nada.
        </p>
      )}
    </Section>
  );
}

function ResyncForm(props: {
  report: HealthReport;
  onCancel: () => void;
  onDone: (r: ResyncProgress) => void;
}) {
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
      className={cn(
        INSET,
        "grid grid-cols-2 gap-x-4 gap-y-3 border-b border-rule pb-5 @xl:grid-cols-4",
      )}
    >
      <Field label="Herramienta" htmlFor={`${id}-tool`}>
        <NativeSelect
          id={`${id}-tool`}
          value={toolKind}
          onChange={(e) => setToolKind(e.target.value)}
          options={[
            ...tools.map((t) => ({ value: t, label: toolName(t) })),
            {
              value: "copilot_vscode",
              label: `${toolName("copilot_vscode")} (no se puede)`,
              disabled: true,
            },
          ]}
        />
      </Field>
      <Field label="Versión" htmlFor={`${id}-version`}>
        <Input
          id={`${id}-version`}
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
      </Field>
      <Field label="Desde" htmlFor={`${id}-since`}>
        <Input
          id={`${id}-since`}
          type="date"
          value={since}
          onChange={(e) => setSince(e.target.value)}
          required
        />
      </Field>
      <Field label="Forge mínimo" htmlFor={`${id}-cli`}>
        <Input
          id={`${id}-cli`}
          value={minCli}
          onChange={(e) => setMinCli(e.target.value)}
          autoComplete="off"
        />
      </Field>
      <Field
        label="Qué se arregla"
        htmlFor={`${id}-reason`}
        error={error}
        className="col-span-full"
      >
        <Input
          id={`${id}-reason`}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          autoComplete="off"
        />
      </Field>
      <div className="col-span-full flex gap-2">
        <Button type="submit" variant="primary" disabled={ask.isPending || !toolKind}>
          Pedir
        </Button>
        <Button variant="ghost" onClick={props.onCancel}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
