import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import { unwrap } from "../api/client.ts";
import { reading } from "../api/reading.ts";
import { useApp } from "../app-context.tsx";
import { CopyField } from "../components/copy-field.tsx";
import {
  Columns,
  INSET,
  LoadFailed,
  Loading,
  PageHeader,
  Section,
  Status,
} from "../components/page.tsx";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "../components/ui/accordion.tsx";
import { Button } from "../components/ui/button.tsx";
import { Dialog, DialogContent, DialogTrigger } from "../components/ui/dialog.tsx";
import { Field, Input } from "../components/ui/input.tsx";
import { NativeSelect } from "../components/ui/native-select.tsx";
import { toast } from "../components/ui/toast.tsx";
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
 * (versiones, dispositivos, issues con una tarea que no vale) y las relecturas; cada fila se abre con qué pasa
 * con los datos y qué hacer. Al lado, el servidor.
 */
export function HealthScreen() {
  const { api } = useApp();
  const health = useQuery({
    queryKey: HEALTH_QUERY,
    queryFn: async () => unwrap(await api.GET("/v1/admin/health")),
    refetchInterval: 60_000,
  });
  const now = new Date();
  const { data: h, failed } = reading(health);
  const context = formatDayTitle(isoDay(madridDate(now)));
  if (!h) {
    return (
      <>
        <PageHeader context={context} title={failed ? "No se pudo leer Salud" : null} />
        <Section title="Salud">
          {failed ? (
            <LoadFailed what="los datos de Salud" onRetry={() => void health.refetch()} />
          ) : (
            <Loading />
          )}
        </Section>
      </>
    );
  }
  return <HealthReportView report={h} now={now} context={context} />;
}

function HealthReportView(props: { report: HealthReport; now: Date; context: string }) {
  const { report: h, now } = props;
  const headline = healthHeadline(h, now);
  const groups: readonly { title: string; rows: readonly Row[] }[] = [
    { title: versionsTitle(h.versions), rows: versionRows(h.versions) },
    { title: devicesTitle(h.devices), rows: deviceRows(h.devices, now) },
    { title: "Issues que no se imputan", rows: h.chargeCodeIssues.map(chargeCodeRow) },
  ].filter((g) => g.rows.length > 0);
  return (
    <>
      <PageHeader context={props.context} title={headline.title} lead={headline.lead} />
      <Columns aside={<ServerSection report={h} now={now} />}>
        {groups.map((g) => (
          <Section key={g.title} flush title={g.title}>
            <Rows rows={g.rows} />
          </Section>
        ))}
        <Section flush title="Relecturas" aside={<ResyncDialog report={h} />}>
          {h.resyncs.length > 0 ? (
            <Rows rows={h.resyncs.map((r) => resyncRow(r, now))} />
          ) : (
            <p className={cn(INSET, "pb-5 text-graphite")}>
              Si un recolector leyó mal, los dispositivos vuelven a leer sin duplicar nada.
            </p>
          )}
        </Section>
      </Columns>
    </>
  );
}

const GRID = "grid min-w-0 flex-1 items-center gap-x-6 @xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]";

/** Qué es, de quién y su estado; al abrirla, qué pasa con los datos y qué hacer. */
function Rows(props: { rows: readonly Row[] }) {
  return (
    <Accordion>
      {props.rows.map((r) => (
        <AccordionItem key={r.key} value={r.key}>
          <AccordionTrigger className={cn(INSET, "py-2.5")}>
            <span className={GRID}>
              <span className="min-w-0">
                <span className="block truncate" title={r.name}>
                  {r.name}
                </span>
                <span
                  className="type-caption block truncate text-graphite @max-xl:hidden"
                  title={r.meta}
                >
                  {r.meta}
                </span>
              </span>
              <Status tone={r.problem ? "bad" : "quiet"}>{r.state}</Status>
            </span>
          </AccordionTrigger>
          <AccordionContent className={cn(INSET, "pt-1 pb-5")}>
            <Explanation row={r} />
          </AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  );
}

function Explanation(props: { row: Row }) {
  const { row: r } = props;
  return (
    <div className="flex max-w-[640px] flex-col gap-3">
      {r.note ? <p className="text-pretty">{r.note}</p> : null}
      {r.command ? <CopyField command={r.command} /> : null}
      {r.facts && r.facts.length > 0 ? (
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-1">
          {r.facts.map((f) => (
            <div key={f.label} className="contents">
              <dt className="text-graphite">
                {f.label}
                {f.sub ? `, ${f.sub}` : ""}
              </dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {r.link?.to === "/work-items/$id" ? (
        <Button asChild className="self-start">
          <Link to="/work-items/$id" params={{ id: r.link.id }}>
            Ver la issue
          </Link>
        </Button>
      ) : null}
    </div>
  );
}

/** El servidor, trabajo a trabajo: primero lo que falla. */
function ServerSection(props: { report: HealthReport; now: Date }) {
  const rows = serverRows(props.report.server, props.now).sort(
    (a, b) => Number(b.problem) - Number(a.problem),
  );
  const upToDate = upToDateLine(props.report.versions);
  return (
    <Section title="Servidor">
      <ul aria-label="Servidor" className="flex flex-col gap-2.5">
        {rows.map((r) => (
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
      {upToDate ? (
        <p className="type-caption mt-4 border-t border-rule pt-3 text-graphite">{upToDate}</p>
      ) : null}
    </Section>
  );
}

// ---- Relecturas (D104, D170)

/** Pedir que los dispositivos vuelvan a leer. */
function ResyncDialog(props: { report: HealthReport }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>Pedir relectura</Button>
      </DialogTrigger>
      <DialogContent
        title="Pedir una relectura"
        description="Los dispositivos vuelven a leer lo que ya leyeron, sin duplicar nada."
        className="w-[min(560px,calc(100vw-32px))]"
      >
        <ResyncForm
          report={props.report}
          onCancel={() => setOpen(false)}
          onDone={() => {
            setOpen(false);
            toast("Relectura pedida. Llega a cada dispositivo con su próximo envío.");
          }}
        />
      </DialogContent>
    </Dialog>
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
      className="grid grid-cols-2 gap-x-4 gap-y-3"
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
      <div className="col-span-full flex justify-end gap-2">
        <Button variant="ghost" onClick={props.onCancel}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" disabled={ask.isPending || !toolKind}>
          Pedir
        </Button>
      </div>
    </form>
  );
}
