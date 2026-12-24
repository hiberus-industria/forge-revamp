import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { unwrap } from "../api/client.ts";
import { reading } from "../api/reading.ts";
import { useApp, useCurrentMe } from "../app-context.tsx";
import { CopyField } from "../components/copy-field.tsx";
import { InstallGuide } from "../components/install-guide.tsx";
import { List, ListRow } from "../components/list.tsx";
import {
  Columns,
  Empty,
  INSET,
  LoadFailed,
  Loading,
  Notice,
  PageHeader,
  Section,
  Status,
} from "../components/page.tsx";
import { RowMenu } from "../components/row-menu.tsx";
import { Button } from "../components/ui/button.tsx";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "../components/ui/dialog.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs.tsx";
import { toast } from "../components/ui/toast.tsx";
import { isManager } from "../layout/navigation.ts";
import { cn } from "../lib/utils.ts";
import { formatLongDay, formatNumber, formatTime, isoDay, madridDate } from "../locale.ts";
import { problemText } from "./catalog-queries.ts";
import { KEY_QUERY, RedmineKeyForm, useRedmineKey } from "./redmine-key.tsx";
import {
  ago,
  type Device,
  type DeviceTool,
  deviceMeta,
  deviceState,
  deviceStateText,
  deviceTone,
  discardedNote,
  holidays,
  isProblem,
  noToolsText,
  otherConnected,
  reducedRanges,
  settingsAdvice,
  settingsHeadline,
  toolLabel,
  toolState,
  workdayRule,
} from "./settings-model.ts";

type Tab = "account" | "devices" | "privacy";
const TABS: readonly { id: Tab; label: string }[] = [
  { id: "account", label: "Cuenta" },
  { id: "devices", label: "Dispositivos" },
  { id: "privacy", label: "Privacidad" },
];

const DEVICES_QUERY = ["me", "devices"] as const;

/**
 * Ajustes (visual-direction § Ajustes): abre en lo que no funciona, si lo hay. Pestañas Cuenta
 * (clave de Redmine, jornada y calendario, acceso), Dispositivos (estado de cada uno y de sus
 * herramientas, D104) y Privacidad (D59, D79).
 */
export function SettingsScreen() {
  const { api } = useApp();
  const search = useSearch({ strict: false }) as { tab?: Tab };
  const navigate = useNavigate();
  const now = new Date();
  const key = useRedmineKey();
  const devices = useQuery({
    queryKey: DEVICES_QUERY,
    queryFn: async () => unwrap(await api.GET("/v1/me/devices")).items,
    refetchInterval: 60_000,
  });
  const shown = reading(devices);
  const list = shown.data ?? [];
  const keyUnread = key.state === "ok" && reading(key.query).data === undefined;
  const headline = settingsHeadline(keyUnread ? "unread" : key.state, shown.data, now);
  const tab: Tab = search.tab ?? headline.tab ?? "account";
  // El titular del problema va con su pestaña; las demás dicen lo suyo.
  const title =
    tab === "privacy"
      ? "Forge nunca lee tus prompts ni tu código"
      : headline.tab === null || headline.tab === tab
        ? headline.title
        : tab === "account"
          ? "Tu cuenta"
          : "Tus dispositivos";
  const counts: Record<Tab, number> = {
    account: key.state === "missing" || key.state === "invalid" ? 1 : 0,
    devices: list.filter((d) => isProblem(deviceState(d, now))).length,
    privacy: 0,
  };
  return (
    <>
      <PageHeader
        title={shown.data || shown.failed ? title : null}
        lead={
          tab === "privacy"
            ? "Guarda cuánto usas la IA, cuándo y en qué rama."
            : title === headline.title
              ? shown.data || shown.failed
                ? headline.lead
                : null
              : tab === "account"
                ? "Tu clave de Redmine, tu acceso y el calendario del año."
                : "Los equipos en los que tienes Forge."
        }
        actions={tab === "devices" && list.length > 0 ? <AddDevice /> : null}
      />
      <Tabs
        value={tab}
        onValueChange={(id) =>
          void navigate({ to: "/settings", search: { tab: id as Tab }, replace: true })
        }
      >
        <TabsList aria-label="Secciones de ajustes">
          {TABS.map((t) => (
            <TabsTrigger key={t.id} value={t.id}>
              {t.label}
              {counts[t.id] > 0 ? (
                <span className="type-caption font-strong text-red-pencil">{counts[t.id]}</span>
              ) : null}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="account">
          <AccountTab />
        </TabsContent>
        <TabsContent value="devices">
          <DevicesTab
            devices={shown.data}
            now={now}
            failed={shown.failed}
            onRetry={() => void devices.refetch()}
          />
        </TabsContent>
        <TabsContent value="privacy">
          <PrivacyTab />
        </TabsContent>
      </Tabs>
    </>
  );
}

// ---- Cuenta

function AccountTab() {
  const me = useCurrentMe();
  const { api } = useApp();
  const { query, state } = useRedmineKey();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [saved, setSaved] = useState(false);
  const year = madridDate(new Date()).year;
  const calendar = useQuery({
    queryKey: ["work-calendar", year],
    queryFn: async () =>
      unwrap(await api.GET("/v1/work-calendar", { params: { query: { year } } })),
    staleTime: 3_600_000,
  });
  const { data: key, failed: keyFailed } = reading(query);
  const { data: workYear, failed: calendarFailed } = reading(calendar);
  const reduced = workYear ? reducedRanges(workYear) : [];
  return (
    <Columns
      aside={
        <Section title="Tu ficha">
          <Facts
            stacked
            facts={[
              ["Nombre", me.name],
              ["Correo", me.email],
              ["Acceso", isManager(me) ? "Manager" : "Persona del equipo"],
            ]}
          />
        </Section>
      }
    >
      <Section title="Redmine">
        {state === "unavailable" ? (
          <Empty message="Este servidor de Forge no está conectado a Redmine." />
        ) : keyFailed ? (
          <LoadFailed what="los datos de tu clave" onRetry={() => void query.refetch()} />
        ) : key === undefined ? (
          <Loading />
        ) : key && !editing ? (
          <>
            <Facts
              facts={[
                ["Usuario", key.login],
                ["Clave", <span key="k" className="mono">{`••••${key.last4}`}</span>],
                [
                  "Último envío",
                  key.lastExportAt
                    ? `${formatLongDay(isoDay(madridDate(new Date(key.lastExportAt))))}, a las ${formatTime(new Date(key.lastExportAt))}`
                    : "Ninguno todavía",
                ],
              ]}
            />
            {key.invalid ? (
              <p className="mt-3 text-red-pencil">
                Redmine ya no la acepta. Al cambiarla se envían las horas pendientes.
              </p>
            ) : null}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button
                variant={key.invalid ? "primary" : "secondary"}
                onClick={() => {
                  setEditing(true);
                  setSaved(false);
                }}
              >
                Cambiar clave
              </Button>
              <Button variant="ghost" onClick={() => setRemoving(true)}>
                Quitar
              </Button>
            </div>
            {saved ? (
              <div className="mt-4">
                <Notice>Clave guardada y comprobada.</Notice>
              </div>
            ) : null}
            <RemoveKeyDialog
              open={removing}
              onOpenChange={setRemoving}
              onRemoved={() => setSaved(false)}
            />
          </>
        ) : (
          <RedmineKeyForm
            onCancel={key ? () => setEditing(false) : undefined}
            onSaved={() => {
              setEditing(false);
              setSaved(true);
            }}
          />
        )}
      </Section>
      <Section title={`Calendario laboral de ${year}`}>
        {calendarFailed ? (
          <LoadFailed what="los días del calendario" onRetry={() => void calendar.refetch()} />
        ) : !workYear ? (
          <Loading />
        ) : (
          <Facts
            facts={[
              ["Jornada", workdayRule(workYear)],
              ...(workYear.covered
                ? ([
                    ["Horas del año", `${formatNumber(workYear.hours)} h`],
                    ["Festivos", capital(holidays(workYear).join("; ")) || "Ninguno"],
                    [
                      "Jornada reducida",
                      reduced.length > 0
                        ? `${capital(reduced.join("; "))}, ${formatNumber(workYear.days.find((d) => d.kind === "reduced")?.hours ?? 7)} h`
                        : "Ninguna",
                    ],
                  ] as const)
                : ([["Festivos", "Aún sin cargar"]] as const)),
            ]}
          />
        )}
      </Section>
    </Columns>
  );
}

function RemoveKeyDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRemoved: () => void;
}) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: async () => {
      const result = await api.DELETE("/v1/me/credentials/redmine");
      if (!result.response.ok && result.response.status !== 404) unwrap(result);
    },
    onSuccess: async () => {
      toast("Clave de Redmine quitada.");
      props.onOpenChange(false);
      props.onRemoved();
      queryClient.setQueryData(KEY_QUERY, null);
      await queryClient.invalidateQueries({ queryKey: ["me"] });
    },
    onError: (error) => toast(problemText(error, "No se pudo quitar la clave."), true),
  });
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        alert
        title="Quitar la clave de Redmine"
        description="Las horas que confirmes esperarán a que pongas otra."
        footer={
          <>
            <DialogClose asChild>
              <Button variant="ghost">Cancelar</Button>
            </DialogClose>
            <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Quitar la clave
            </Button>
          </>
        }
      />
    </Dialog>
  );
}

/** Pares de dato y valor; en móvil, el valor debajo. */
function Facts(props: {
  facts: readonly (readonly [string, ReactNode])[];
  /** En la columna de al lado no cabe el dato junto a su nombre. */
  stacked?: boolean;
}) {
  return (
    <dl
      className={cn(
        "grid gap-x-6",
        props.stacked ? "[&_dd]:mb-2" : "@xl:grid-cols-[150px_minmax(0,1fr)] @xl:gap-y-2",
      )}
    >
      {props.facts.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-graphite">{label}</dt>
          <dd className="m-0 text-pretty @max-xl:mb-2">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const capital = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

// ---- Dispositivos

function DevicesTab(props: {
  devices: readonly Device[] | undefined;
  now: Date;
  failed: boolean;
  onRetry: () => void;
}) {
  const { devices, now } = props;
  if (props.failed || !devices) {
    return (
      <Section title="Tus dispositivos">
        {props.failed ? (
          <LoadFailed what="tus dispositivos" onRetry={props.onRetry} />
        ) : (
          <Loading />
        )}
      </Section>
    );
  }
  if (devices.length === 0) {
    return (
      <Section title="Comando de instalación">
        <InstallGuide />
      </Section>
    );
  }
  // Son pocos: cada uno entero, sin tener que abrirlo.
  return (
    <div className="grid items-start gap-5 @3xl:grid-cols-2">
      {devices.map((d) => (
        <DeviceSection key={d.id} device={d} devices={devices} now={now} />
      ))}
    </div>
  );
}

function AddDevice() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button>
          <Plus aria-hidden />
          <span className="max-md:sr-only">Añadir dispositivo</span>
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Añadir un dispositivo"
        description="Un comando en el equipo nuevo, sin permisos de administrador."
        className="w-[min(656px,calc(100vw-32px))]"
      >
        <InstallGuide />
      </DialogContent>
    </Dialog>
  );
}

/** Un dispositivo: cómo está, cada herramienta y, si algo falla, qué hacer. */
function DeviceSection(props: { device: Device; devices: readonly Device[]; now: Date }) {
  const { device, now } = props;
  const [removing, setRemoving] = useState(false);
  const state = deviceState(device, now);
  const tools = (device.status?.tools ?? []).filter((t) => t.detected);
  // No depende del estado: uno sin conexión puede decir antes que le falla una herramienta.
  const offline = device.connection !== "online";
  const other = offline ? otherConnected(props.devices, device.id) : null;
  const discarded = (device.status?.discardedChannels ?? []).some((c) => c.count > 0);
  return (
    <Section
      title={device.label}
      aside={
        <RowMenu
          of={device.label}
          actions={[{ label: "Quitar dispositivo…", run: () => setRemoving(true) }]}
        />
      }
    >
      <div className="-mt-2 flex flex-wrap items-baseline justify-between gap-x-6">
        <Status tone={deviceTone(state)}>{deviceStateText(state, now)}</Status>
        <span className="type-caption text-graphite">
          {deviceMeta(device)}
          {device.status ? `, última señal ${ago(device.status.at, now)}` : ""}
        </span>
      </div>
      {offline ? (
        <div className="mt-4 flex flex-col gap-2">
          <p className="text-pretty">
            {other ? `Tu ${other.label} sí se conecta. ` : ""}Si está encendido, compruébalo en él
            con:
          </p>
          <CopyField command="forge doctor" />
        </div>
      ) : null}
      <ul aria-label={`Herramientas de ${device.label}`} className="mt-4 border-t border-rule">
        {tools.length > 0 ? (
          tools.map((t) => <ToolRow key={t.toolKind} tool={t} now={now} />)
        ) : (
          <li className="pt-2 text-graphite">{noToolsText(device)}</li>
        )}
      </ul>
      {discarded ? (
        <p className="type-caption mt-3 text-pretty text-graphite">{discardedNote(device)}</p>
      ) : null}
      <RemoveDialog device={device} open={removing} onOpenChange={setRemoving} />
    </Section>
  );
}

/** Una herramienta: su versión, su estado y, debajo, qué hacer. */
function ToolRow(props: { tool: DeviceTool; now: Date }) {
  const { tool } = props;
  const state = toolState(tool, props.now);
  const advice = settingsAdvice(tool);
  return (
    <li className="flex flex-col gap-1 border-b border-rule py-2 last:border-b-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span>{toolLabel(tool)}</span>
        <Status tone={state.tone}>{state.text}</Status>
      </div>
      {advice ? (
        <p className="type-caption text-pretty text-graphite">
          {advice.text.split(/(forge doctor --fix)/).map((part, i) =>
            i % 2 === 1 ? (
              <code key={part} className="mono whitespace-nowrap">
                {part}
              </code>
            ) : (
              part
            ),
          )}
        </p>
      ) : null}
      {advice?.command ? <CopyField command={advice.command} /> : null}
      {tool.toolKind === "codex" ? (
        <p className="type-caption text-pretty text-graphite">
          En la terminal va con tu cuenta: 0{"\u00a0"}€ para Hiberus. Su tarifa API se ve en
          Proyectos.
        </p>
      ) : null}
    </li>
  );
}

function RemoveDialog(props: {
  device: Device;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const { device } = props;
  const remove = useMutation({
    mutationFn: async () => {
      const result = await api.DELETE("/v1/me/devices/{id}", {
        params: { path: { id: device.id } },
      });
      if (!result.response.ok) unwrap(result);
    },
    onSuccess: async () => {
      toast(`${device.label} quitado.`);
      await Promise.all(
        [DEVICES_QUERY, ["me"]].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey: [...queryKey] }),
        ),
      );
    },
    onError: (error) => toast(problemText(error, "No se pudo quitar el dispositivo."), true),
  });
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        alert
        title={`Quitar ${device.label}`}
        description="Deja de enviar. Lo que tenga pendiente se envía si vuelves a entrar en él con forge login. Lo ya recibido se queda."
        footer={
          <>
            <DialogClose asChild>
              <Button variant="ghost">Cancelar</Button>
            </DialogClose>
            <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Quitar dispositivo
            </Button>
          </>
        }
      />
    </Dialog>
  );
}

// ---- Privacidad (D59, D79)

const FIELDS: readonly [string, string, string][] = [
  ["occurredAt", "2026-12-18T10:31:22Z", "De qué día es y cuánto duró tu actividad."],
  ["deviceId", "0193…", "Tu nombre no va: sale de tu inicio de sesión."],
  ["tool", "claude_code 2.1.341", "Herramienta y versión."],
  ["model", "claude-sonnet-5-5", "De él sale el precio."],
  ["tokens", "entrada 1.200, salida 830, caché 56.100", "Cantidades: no dicen qué escribiste."],
  ["initiator", "agent", "Quién la hizo: el agente, un subagente o una compactación."],
  ["effort", "high", "Nivel de razonamiento."],
  [
    "reported.costUsd",
    "null",
    "El coste que da la herramienta. El de Claude Code no se envía: se calcula con los tokens.",
  ],
  ["context.repo", "github.com/hiberus/picking", "El repositorio en el que estabas."],
  ["context.branch", "56-pantalla-login", "Lleva a la issue y a su tarea de Redmine."],
  ["context.path", "~/dev/picking/web", "Agrupa en Horas lo que no tiene tarea. Sin tu usuario."],
  ["session.title", "null", "Siempre vacío."],
];

const RAW = JSON.stringify(
  {
    schema: "forge.usage.v1",
    eventId: "sha256:9c41…",
    occurredAt: "2026-12-18T10:31:22.120Z",
    deviceId: "0193…",
    tool: { kind: "claude_code", version: "2.1.341" },
    parserRev: 1,
    session: { externalId: "8f1c…", parentExternalId: null, title: null },
    provider: { raw: "anthropic" },
    model: { raw: "claude-sonnet-5-5" },
    tokens: {
      input: 1200,
      output: 830,
      cacheRead: 54000,
      cacheWrite5m: 0,
      cacheWrite1h: 2100,
      reasoning: 0,
    },
    speed: "standard",
    initiator: "agent",
    effort: "high",
    reported: { costUsd: null, credits: null },
    context: {
      repo: "github.com/hiberus/picking",
      branch: "56-pantalla-login",
      path: "~/dev/picking/web",
      pathKind: "posix",
    },
    durationMs: 4210,
    contextLimit: null,
    estimated: false,
  },
  null,
  2,
);

const WHO: readonly [string, string][] = [
  ["Tú", "Todo tu detalle."],
  [
    "Todo el área",
    "Totales por cliente, proyecto y tipo de issue, sin nombres. Si solo una persona usa una herramienta, se puede adivinar.",
  ],
  ["Managers", "Todo, también por persona."],
  ["Quien vea la PR en GitHub", "Su coste por herramienta y lo normal de su tipo, sin nombres."],
];

function PrivacyTab() {
  const [raw, setRaw] = useState(false);
  return (
    <Columns
      aside={
        <Section title="Quién ve qué">
          <dl className="flex flex-col gap-3">
            {WHO.map(([who, what]) => (
              <div key={who}>
                <dt>{who}</dt>
                <dd className="text-pretty text-graphite">{what}</dd>
              </div>
            ))}
          </dl>
        </Section>
      }
    >
      <Section title="Qué recoge Forge">
        <div className="grid gap-6 @xl:grid-cols-2">
          <Points
            title="Recoge"
            points={[
              "Herramienta, modelo, tokens y coste",
              "Repositorio, rama y carpeta",
              "Hora y dispositivo",
              "Quién hizo cada llamada (el agente o un subagente) y su esfuerzo",
              "Qué herramientas de IA tienes, su versión y si su uso llega a Forge",
              "Cuántos usos descarta por no pagarlos Hiberus y de qué proveedor",
              "La versión de Forge y lo que falla en forge doctor",
              "Estados y fechas de issues, PR y tareas",
            ]}
          />
          <Points
            title="Nunca lee ni envía"
            points={[
              "Tus prompts",
              "Las respuestas del modelo",
              "Tu código, tus diffs y tus documentos",
              "Los títulos de tus sesiones",
              "Los textos de PR, commits y notas de Redmine",
            ]}
          />
        </div>
      </Section>
      <Section
        flush
        title="Un uso, tal cual sale de tu dispositivo"
        aside={
          <Button onClick={() => setRaw((r) => !r)}>{raw ? "Ver explicado" : "Ver el JSON"}</Button>
        }
      >
        {raw ? (
          <pre className={cn(INSET, "mono type-caption overflow-x-auto pb-5")}>{RAW}</pre>
        ) : (
          <List label="Campos de un uso" columns="max-content minmax(0, 1fr) minmax(0, 1.2fr)">
            {FIELDS.map(([field, value, note]) => (
              <ListRow key={field} className="gap-y-0 py-2">
                <span className="mono">{field}</span>
                <span className="mono text-graphite [overflow-wrap:anywhere]">{value}</span>
                <span className="text-pretty text-graphite">{note}</span>
              </ListRow>
            ))}
          </List>
        )}
      </Section>
    </Columns>
  );
}

export function Points(props: { title: string; points: readonly string[] }) {
  return (
    <div>
      <h3 className="mb-1.5 font-strong">{props.title}</h3>
      <ul className="flex list-disc flex-col gap-1 pl-4 marker:text-graphite">
        {props.points.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </div>
  );
}
