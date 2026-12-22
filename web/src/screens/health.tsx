import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { CopyField } from "../components/copy-field.tsx";
import { List, ListRow } from "../components/list.tsx";
import {
  type Detail,
  DetailRow,
  INSET,
  ListDetail,
  LoadFailed,
  Loading,
  PageHeader,
  Section,
  Status,
} from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { Dialog, DialogContent, DialogTrigger } from "../components/ui/dialog.tsx";
import { Field, Input } from "../components/ui/input.tsx";
import { NativeSelect } from "../components/ui/native-select.tsx";
import { toast } from "../components/ui/toast.tsx";
import { Hint } from "../components/ui/tooltip.tsx";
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
 * (versiones, dispositivos, issues con una tarea que no vale), las relecturas y el servidor; al lado, el
 * detalle de lo elegido: qué pasa con los datos y qué hacer.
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
  return <HealthReportView report={h} now={now} context={context} />;
}

function HealthReportView(props: { report: HealthReport; now: Date; context: string }) {
  const { report: h, now } = props;
  const [chosen, setChosen] = useState<string | null>(null);
  const headline = healthHeadline(h, now);
  const server = serverRows(h.server, now).sort((a, b) => Number(b.problem) - Number(a.problem));
  const upToDate = upToDateLine(h.versions);
  const groups: readonly { title: string; rows: readonly Row[]; aside?: ReactNode }[] = [
    { title: versionsTitle(h.versions), rows: versionRows(h.versions) },
    { title: devicesTitle(h.devices), rows: deviceRows(h.devices, now) },
    { title: "Issues que no se imputan", rows: h.chargeCodeIssues.map(chargeCodeRow) },
  ].filter((g) => g.rows.length > 0);
  const resyncs = h.resyncs.map((r) => resyncRow(r, now));
  const all = [...groups.flatMap((g) => g.rows), ...resyncs, ...server];
  const shown = all.find((r) => r.key === chosen) ?? all[0];
  const list = (label: string, rows: readonly Row[]) => (
    <Rows label={label} rows={rows} shown={shown?.key} chosen={chosen} onChoose={setChosen} />
  );
  return (
    <>
      <PageHeader context={props.context} title={headline.title} lead={headline.lead} />
      <ListDetail
        detail={shown ? rowDetail(shown) : null}
        open={chosen !== null}
        onClose={() => setChosen(null)}
      >
        {groups.map((g) => (
          <Section key={g.title} flush title={g.title}>
            {list(g.title, g.rows)}
          </Section>
        ))}
        <Section flush title="Relecturas" aside={<ResyncDialog report={h} />}>
          {resyncs.length > 0 ? (
            list("Relecturas", resyncs)
          ) : (
            <p className={cn(INSET, "pb-3 text-graphite")}>
              Si un recolector leyó mal, los dispositivos vuelven a leer sin duplicar nada.
            </p>
          )}
        </Section>
        <Section
          flush
          title="Servidor"
          aside={upToDate ? <Hint label="Versiones que se leen bien">{upToDate}</Hint> : undefined}
        >
          {list("Servidor", server)}
        </Section>
      </ListDetail>
    </>
  );
}

/** Qué es y su estado, en dos líneas como mucho; al pulsar, su detalle. */
function Rows(props: {
  label: string;
  rows: readonly Row[];
  shown: string | undefined;
  chosen: string | null;
  onChoose: (key: string) => void;
}) {
  return (
    <List label={props.label} columns="minmax(0, 1.2fr) minmax(0, 1fr)">
      {props.rows.map((r) => (
        <ListRow
          key={r.key}
          interactive
          selected={r.key === props.shown}
          className={cn("items-center", r.key !== props.chosen && "@max-4xl:bg-transparent")}
        >
          <span className="min-w-0">
            <button
              type="button"
              aria-pressed={r.key === props.chosen}
              title={r.name}
              onClick={() => props.onChoose(r.key)}
              className="block max-w-full cursor-pointer truncate text-left after:absolute after:inset-0"
            >
              {r.name}
            </button>
            <span
              className="type-caption block truncate text-graphite @max-xl:hidden"
              title={r.meta}
            >
              {r.meta}
            </span>
          </span>
          <Status tone={r.problem ? "bad" : r.state === "Al día" ? "good" : "quiet"}>
            <span className="line-clamp-2">{r.state}</span>
          </Status>
        </ListRow>
      ))}
    </List>
  );
}

/** El detalle: qué pasa con los datos, qué hacer y a quién afecta. */
const rowDetail = (r: Row): Detail => ({
  key: r.key,
  title: r.name,
  context: r.meta,
  body: (
    <div className="flex flex-col gap-4">
      <Status tone={r.problem ? "bad" : r.state === "Al día" ? "good" : "quiet"}>{r.state}</Status>
      {r.note ? (
        <p className={cn("text-pretty", r.problem && r.noteProblem && "text-red-pencil")}>
          {r.link?.to === "/catalog" ? (
            <Link to="/catalog" className="link">
              {r.note}
            </Link>
          ) : (
            r.note
          )}
        </p>
      ) : null}
      {r.command ? <CopyField command={r.command} /> : null}
      {r.facts && r.facts.length > 0 ? (
        <ul className="border-t border-ink">
          {r.facts.map((f) => (
            <DetailRow key={f.label} label={f.label} sub={f.sub} value={f.value} />
          ))}
        </ul>
      ) : null}
      {r.link?.to === "/work-items/$id" ? (
        <Button asChild className="self-start">
          <Link to="/work-items/$id" params={{ id: r.link.id }}>
            Ver la issue
          </Link>
        </Button>
      ) : null}
    </div>
  ),
});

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
