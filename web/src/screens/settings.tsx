import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronRight, Plus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp, useCurrentMe } from "../app-context.tsx";
import { List, ListRow } from "../components/list.tsx";
import {
  Empty,
  INSET,
  LoadFailed,
  Loading,
  Notice,
  PageHeader,
  Section,
  Status,
} from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs.tsx";
import { isManager } from "../layout/navigation.ts";
import { cn } from "../lib/utils.ts";
import { formatLongDay, formatNumber, formatTime, isoDay, madridDate } from "../locale.ts";
import { problemText } from "./catalog-queries.ts";
import { KEY_QUERY, RedmineKeyForm, useRedmineKey } from "./redmine-key.tsx";
import {
  collectorName,
  collectorSource,
  collectorState,
  type Device,
  deviceMeta,
  deviceState,
  deviceStateText,
  discardedNote,
  holidays,
  isProblem,
  otherSending,
  pausedNote,
  reducedRanges,
  settingsHeadline,
  workdayRule,
} from "./settings-model.ts";

type Tab = "account" | "devices" | "privacy";
const TABS: readonly { id: Tab; label: string }[] = [
  { id: "account", label: "Cuenta" },
  { id: "devices", label: "Dispositivos" },
  { id: "privacy", label: "Privacidad" },
];

const DEVICES_QUERY = ["me", "devices"] as const;

/** Las hojas de una pestaña: de lectura, a un ancho cómodo. */
const STACK = "flex max-w-[860px] flex-col gap-6";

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
  const list = devices.data ?? [];
  const headline = settingsHeadline(key.state, list, now);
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
        context="Ajustes"
        title={devices.data || devices.error ? title : "Ajustes"}
        lead={devices.data && title === headline.title ? headline.lead : undefined}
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
        <TabsContent value="account" className={STACK}>
          <AccountTab />
        </TabsContent>
        <TabsContent value="devices" className={STACK}>
          <DevicesTab
            devices={devices.data}
            now={now}
            failed={!!devices.error}
            onRetry={() => void devices.refetch()}
          />
        </TabsContent>
        <TabsContent value="privacy" className={STACK}>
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
  const queryClient = useQueryClient();
  const { query, state } = useRedmineKey();
  const [editing, setEditing] = useState(false);
  const [askRemove, setAskRemove] = useState(false);
  const [saved, setSaved] = useState(false);
  const year = madridDate(new Date()).year;
  const calendar = useQuery({
    queryKey: ["work-calendar", year],
    queryFn: async () =>
      unwrap(await api.GET("/v1/work-calendar", { params: { query: { year } } })),
    staleTime: 3_600_000,
  });
  const remove = useMutation({
    mutationFn: async () => {
      const result = await api.DELETE("/v1/me/credentials/redmine");
      if (!result.response.ok && result.response.status !== 404) unwrap(result);
    },
    onSuccess: async () => {
      queryClient.setQueryData(KEY_QUERY, null);
      setAskRemove(false);
      setSaved(false);
      await queryClient.invalidateQueries({ queryKey: ["me"] });
    },
  });
  const key = query.data;
  const reduced = calendar.data ? reducedRanges(calendar.data) : [];
  return (
    <>
      <Section title="Redmine">
        {state === "unavailable" ? (
          <Empty message="Este servidor de Forge no está conectado a Redmine." />
        ) : query.error ? (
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
              {askRemove ? (
                <>
                  <span className="type-caption basis-full text-graphite">
                    Las horas que confirmes esperarán a que pongas otra.
                  </span>
                  <Button
                    variant="danger"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate()}
                  >
                    Quitar la clave
                  </Button>
                  <Button variant="ghost" onClick={() => setAskRemove(false)}>
                    Mantener
                  </Button>
                  {remove.error ? (
                    <span role="alert" className="type-caption basis-full text-red-pencil">
                      {problemText(remove.error, "No se pudo quitar la clave.")}
                    </span>
                  ) : null}
                </>
              ) : (
                <>
                  <Button
                    variant={key.invalid ? "primary" : "secondary"}
                    onClick={() => {
                      setEditing(true);
                      setSaved(false);
                    }}
                  >
                    Cambiar clave
                  </Button>
                  <Button variant="ghost" onClick={() => setAskRemove(true)}>
                    Quitar
                  </Button>
                </>
              )}
            </div>
            {saved ? (
              <div className="mt-4">
                <Notice>Clave guardada y comprobada.</Notice>
              </div>
            ) : null}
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
      <Section title="Tu ficha">
        <Facts
          facts={[
            ["Nombre", me.name],
            ["Correo", me.email],
            ["Acceso", isManager(me) ? "Manager" : "Persona del equipo"],
          ]}
        />
      </Section>
      <Section title={`Calendario laboral de ${year}`}>
        {calendar.error ? (
          <LoadFailed what="los días del calendario" onRetry={() => void calendar.refetch()} />
        ) : !calendar.data ? (
          <Loading />
        ) : (
          <Facts
            facts={[
              ["Jornada", workdayRule(calendar.data)],
              ...(calendar.data.covered
                ? ([
                    ["Horas del año", `${formatNumber(calendar.data.hours)} h`],
                    ["Festivos", capital(holidays(calendar.data).join("; ")) || "Ninguno"],
                    [
                      "Jornada reducida",
                      reduced.length > 0
                        ? `${capital(reduced.join("; "))}, ${formatNumber(calendar.data.days.find((d) => d.kind === "reduced")?.hours ?? 7)} h`
                        : "Ninguna",
                    ],
                  ] as const)
                : ([["Festivos", "Aún sin cargar"]] as const)),
            ]}
          />
        )}
      </Section>
    </>
  );
}

/** Pares de dato y valor; en móvil, el valor debajo. */
function Facts(props: { facts: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="grid gap-x-6 @xl:grid-cols-[150px_minmax(0,1fr)] @xl:gap-y-2">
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
  const devices = props.devices ?? [];
  const [adding, setAdding] = useState(false);
  // Sin tocar nada, se despliega el primero con un problema (también si la lista llega después).
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const open =
    chosen === undefined
      ? (devices.find((d) => isProblem(deviceState(d, props.now)))?.id ?? null)
      : chosen;
  const [removed, setRemoved] = useState<string | null>(null);
  const origin = window.location.origin;
  const none = props.devices !== undefined && devices.length === 0;
  return (
    <Section
      flush
      title="Tus dispositivos"
      aside={
        none ? null : (
          <Button onClick={() => setAdding((a) => !a)}>
            {adding ? null : <Plus aria-hidden />}
            {adding ? "Cerrar" : "Añadir"}
          </Button>
        )
      }
    >
      {adding || none ? (
        <div className={cn(INSET, "pb-4")}>
          <div className="flex flex-col gap-3 rounded-md bg-paper p-4">
            <Command where="macOS, Linux y WSL">curl -fsSL {origin}/install.sh | bash</Command>
            <Command where="Windows, en PowerShell">irm {origin}/install.ps1 | iex</Command>
          </div>
        </div>
      ) : null}
      {props.failed ? (
        <div className={cn(INSET, "pb-3")}>
          <LoadFailed what="tus dispositivos" onRetry={props.onRetry} />
        </div>
      ) : props.devices === undefined ? (
        <div className={cn(INSET, "pb-3")}>
          <Loading />
        </div>
      ) : (
        <ul aria-label="Tus dispositivos">
          {devices.map((d) => (
            <DeviceItem
              key={d.id}
              device={d}
              devices={devices}
              now={props.now}
              open={open === d.id}
              onToggle={() => setChosen(open === d.id ? null : d.id)}
              onRemoved={() => setRemoved(d.label)}
            />
          ))}
        </ul>
      )}
      {removed ? (
        <div className={cn(INSET, "pt-3 pb-3")}>
          <Notice>{removed} quitado.</Notice>
        </div>
      ) : null}
    </Section>
  );
}

function Command(props: { where: string; children: ReactNode }) {
  return (
    <div>
      <span className="type-caption block text-graphite">{props.where}</span>
      <code className="mono break-all">{props.children}</code>
    </div>
  );
}

function DeviceItem(props: {
  device: Device;
  devices: readonly Device[];
  now: Date;
  open: boolean;
  onToggle: () => void;
  onRemoved: () => void;
}) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const { device, now } = props;
  const state = deviceState(device, now);
  const problem = isProblem(state);
  const [askRemove, setAskRemove] = useState(false);
  const remove = useMutation({
    mutationFn: async () => {
      const result = await api.DELETE("/v1/me/devices/{id}", {
        params: { path: { id: device.id } },
      });
      if (!result.response.ok) unwrap(result);
    },
    onSuccess: async () => {
      props.onRemoved();
      await Promise.all(
        [DEVICES_QUERY, ["me"]].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey: [...queryKey] }),
        ),
      );
    },
  });
  const collectors = (device.status?.collectors ?? []).filter((c) => c.detected);
  const offline = state.kind === "offline" || state.kind === "covered";
  const other = offline ? otherSending(props.devices, device.id) : null;
  const panelId = `device-${device.id}`;
  return (
    <li className="border-b border-rule last:border-b-0">
      <button
        type="button"
        aria-expanded={props.open}
        aria-controls={panelId}
        onClick={props.onToggle}
        className={cn(
          INSET,
          "flex w-full cursor-pointer items-center gap-3 py-3 text-left hover:bg-hover-veil",
        )}
      >
        <ChevronRight
          aria-hidden
          className={cn("size-4 flex-none text-graphite", props.open && "rotate-90")}
        />
        <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-6">
          <span className="min-w-0">
            <span className="block font-strong break-words">{device.label}</span>
            <span className="type-caption block text-graphite">{deviceMeta(device, now)}</span>
          </span>
          <Status tone={problem ? "bad" : offline ? "quiet" : "good"}>
            {deviceStateText(state)}
          </Status>
        </span>
      </button>
      {props.open ? (
        <div id={panelId} className={cn(INSET, "pb-4")}>
          <div className="flex flex-col gap-4 rounded-md bg-paper p-4">
            {offline ? (
              <p>
                Si está encendido, ejecuta <code className="mono">forge doctor</code> en él.
                {other ? ` Tu ${other.label} sí envía.` : ""}
              </p>
            ) : null}
            {state.kind === "paused"
              ? state.collectors.map((c) => (
                  <p key={c.toolKind} className="text-pretty">
                    {pausedNote(c)}
                  </p>
                ))
              : null}
            {collectors.length > 0 ? (
              <ul aria-label={`Herramientas de ${device.label}`} className="flex flex-col gap-1.5">
                {collectors.map((c) => {
                  const s = collectorState(c);
                  return (
                    <li
                      key={c.toolKind}
                      className="flex flex-wrap items-baseline justify-between gap-x-6"
                    >
                      <span title={collectorSource(c.toolKind)}>{collectorName(c)}</span>
                      <Status tone={s.problem ? "bad" : c.state === "ok" ? "good" : "quiet"}>
                        {s.text}
                      </Status>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-graphite">
                {device.status
                  ? "No ha encontrado ninguna herramienta de IA."
                  : "Aún no ha enviado su primera señal."}
              </p>
            )}
            {(device.status?.discardedChannels ?? []).some((c) => c.count > 0) ? (
              <p className="type-caption text-graphite">{discardedNote(device)}</p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              {askRemove ? (
                <>
                  <span className="type-caption basis-full text-graphite">
                    Su uso pendiente se perderá. Lo ya recibido se queda.
                  </span>
                  <Button
                    variant="danger"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate()}
                  >
                    Quitar dispositivo
                  </Button>
                  <Button variant="ghost" onClick={() => setAskRemove(false)}>
                    Mantener
                  </Button>
                  {remove.error ? (
                    <span role="alert" className="type-caption basis-full text-red-pencil">
                      {problemText(remove.error, "No se pudo quitar el dispositivo.")}
                    </span>
                  ) : null}
                </>
              ) : (
                <Button onClick={() => setAskRemove(true)}>Quitar dispositivo</Button>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </li>
  );
}

// ---- Privacidad (D59, D79)

const FIELDS: readonly [string, string, string][] = [
  ["occurredAt", "2026-12-18T10:31:22Z", "De qué día es y cuánto duró tu actividad."],
  ["deviceId", "0193…", "Tu nombre no va: sale de tu inicio de sesión."],
  ["tool", "claude_code 2.1.341", "Herramienta y versión."],
  ["model", "claude-sonnet-5-5", "De él sale el precio."],
  ["tokens", "entrada 1.200, salida 830, caché 56.100", "Cantidades: no dicen qué escribiste."],
  ["initiator", "user", "Quién la hizo: tú, el agente o un subagente."],
  ["effort", "high", "Nivel de razonamiento."],
  ["reported.costUsd", "0,0311", "El coste que da la herramienta, si lo da."],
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
    initiator: "user",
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
    <>
      <Section title="Qué recoge Forge">
        <div className="grid gap-6 @xl:grid-cols-2">
          <Points
            title="Recoge"
            points={[
              "Herramienta, modelo, tokens y coste",
              "Repositorio, rama y carpeta",
              "Hora y dispositivo",
              "Quién hizo cada llamada (tú o el agente) y su esfuerzo",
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
      <Section flush title="Quién ve qué">
        <List label="Quién ve qué" columns="max-content minmax(0, 1fr)">
          {WHO.map(([who, what]) => (
            <ListRow key={who} className="py-2.5">
              <span className="font-strong">{who}</span>
              <span className="text-pretty">{what}</span>
            </ListRow>
          ))}
        </List>
      </Section>
      <Section
        flush
        title="Un uso, tal cual sale de tu dispositivo"
        aside={
          <Button onClick={() => setRaw((r) => !r)}>{raw ? "Ver explicado" : "Ver el JSON"}</Button>
        }
      >
        {raw ? (
          <div className={cn(INSET, "pb-3")}>
            <pre className="mono type-caption overflow-x-auto rounded-md bg-paper p-4">{RAW}</pre>
          </div>
        ) : (
          <List label="Campos de un uso" columns="max-content minmax(0, 1fr) minmax(0, 1.2fr)">
            {FIELDS.map(([field, value, note]) => (
              <ListRow key={field} className="gap-y-0 py-2">
                <span className="mono">{field}</span>
                <span className="mono break-all text-graphite">{value}</span>
                <span className="type-caption text-pretty text-graphite">{note}</span>
              </ListRow>
            ))}
          </List>
        )}
      </Section>
    </>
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
