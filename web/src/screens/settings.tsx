import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp, useCurrentMe } from "../app-context.tsx";
import { LoadFailed, PageHeader, Sheet, Sheets } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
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
  const counts: Record<Tab, number> = {
    account: key.state === "missing" || key.state === "invalid" ? 1 : 0,
    devices: list.filter((d) => isProblem(deviceState(d, now))).length,
    privacy: 0,
  };
  return (
    <>
      <PageHeader
        context="Ajustes"
        title={devices.data || devices.error ? headline.title : "Ajustes"}
        lead={devices.data ? headline.lead : undefined}
      />
      <div role="tablist" aria-label="Secciones de ajustes" className="flex">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`settings-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`settings-panel-${t.id}`}
            onClick={() => void navigate({ to: "/settings", search: { tab: t.id }, replace: true })}
            className={cn(
              "h-11 cursor-pointer rounded-t-md px-5",
              tab === t.id
                ? "bg-sheet font-strong shadow-[inset_0_3px_0_var(--highlighter)]"
                : "text-graphite",
            )}
          >
            {t.label}
            {counts[t.id] > 0 ? (
              <span className="pencil-red type-caption ml-2 font-normal">{counts[t.id]}</span>
            ) : null}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`settings-panel-${tab}`} aria-labelledby={`settings-tab-${tab}`}>
        {tab === "account" ? <AccountTab /> : null}
        {tab === "devices" ? (
          devices.error ? (
            <Sheet title="Tus dispositivos">
              <LoadFailed what="tus dispositivos" onRetry={() => void devices.refetch()} />
            </Sheet>
          ) : (
            <DevicesTab devices={list} loading={!devices.data} now={now} />
          )
        ) : null}
        {tab === "privacy" ? <PrivacyTab /> : null}
      </div>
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
  return (
    <Sheets>
      <Sheet title="Redmine" aside="Con tu clave, Forge envía las horas que confirmas.">
        {state === "unavailable" ? (
          <p className="text-graphite">Este servidor de Forge no está conectado a Redmine.</p>
        ) : query.error ? (
          <LoadFailed what="tu clave de Redmine" onRetry={() => void query.refetch()} />
        ) : key === undefined ? (
          <p className="text-graphite">Cargando…</p>
        ) : key && !editing ? (
          <>
            <dl className="grid grid-cols-[180px_minmax(0,1fr)] gap-x-6 gap-y-2 @max-[760px]:grid-cols-1">
              <dt className="text-graphite">Conectado como</dt>
              <dd className="font-strong">{key.login}</dd>
              <dt className="text-graphite">Clave</dt>
              <dd className="mono">••••••••••••{key.last4}</dd>
              <dt className="text-graphite">Último envío</dt>
              <dd>
                {key.lastExportAt
                  ? `${capital(formatLongDay(isoDay(madridDate(new Date(key.lastExportAt)))))}, a las ${formatTime(new Date(key.lastExportAt))}`
                  : "Todavía no has enviado horas."}
              </dd>
            </dl>
            {key.invalid ? (
              <p className="pencil-red mt-4">
                Redmine ya no acepta esta clave. Cámbiala: las horas pendientes se enviarán solas.
              </p>
            ) : null}
            <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-3">
              {askRemove ? (
                <>
                  <span className="type-caption basis-full text-graphite">
                    Las horas que confirmes quedarán pendientes de envío hasta que pongas otra. Lo
                    ya enviado se queda en Redmine.
                  </span>
                  <Button
                    variant="danger"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate()}
                  >
                    Quitar la clave
                  </Button>
                  <Button variant="link" onClick={() => setAskRemove(false)}>
                    Mantener
                  </Button>
                  {remove.error ? (
                    <span className="pencil-red type-caption basis-full">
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
                  <Button variant="link" onClick={() => setAskRemove(true)}>
                    Quitar
                  </Button>
                </>
              )}
            </div>
            {saved ? (
              <p className="mt-4 rounded-sm bg-highlighter-soft px-3 py-2">
                Clave guardada. Comprobada contra Redmine: funciona.
              </p>
            ) : null}
          </>
        ) : (
          <>
            {key === null ? (
              <p className="pencil-red mb-4">
                Sin clave, los días se siguen confirmando, pero las horas quedan pendientes de envío
                hasta que la pongas.
              </p>
            ) : null}
            <RedmineKeyForm
              onCancel={key ? () => setEditing(false) : undefined}
              onSaved={() => {
                setEditing(false);
                setSaved(true);
              }}
            />
          </>
        )}
      </Sheet>
      <Sheet title="Tu ficha" aside="Si algo no cuadra, díselo a un manager.">
        <dl className="grid grid-cols-[180px_minmax(0,1fr)] gap-x-6 gap-y-3 @max-[760px]:grid-cols-1">
          <dt className="text-graphite">Jornada</dt>
          <dd>
            {calendar.data ? (
              <>
                <span>{workdayRule(calendar.data)}</span>
                <span className="type-caption block text-graphite">
                  {calendar.data.covered
                    ? `${formatNumber(calendar.data.hours)} h en ${calendar.data.year}, según el calendario laboral. Horas te avisa si faltan horas.`
                    : `Aún no está el calendario laboral de ${calendar.data.year}: se aplica la regla general, sin festivos.`}
                </span>
              </>
            ) : calendar.error ? (
              "No se pudo cargar el calendario."
            ) : (
              "Cargando…"
            )}
          </dd>
          {calendar.data?.covered ? (
            <>
              <dt className="text-graphite">Festivos</dt>
              <dd>{holidays(calendar.data).join(", ") || "Ninguno"}</dd>
              <dt className="text-graphite">Jornada reducida</dt>
              <dd>
                {reducedRanges(calendar.data).join(", ") || "Ninguna"}
                {reducedRanges(calendar.data).length > 0 ? (
                  <span className="type-caption block text-graphite">
                    {formatNumber(calendar.data.days.find((d) => d.kind === "reduced")?.hours ?? 7)}
                    {"\u00a0h esos días."}
                  </span>
                ) : null}
              </dd>
            </>
          ) : null}
          <dt className="text-graphite">Acceso</dt>
          <dd>
            {isManager(me) ? "Manager" : "Usuario"}
            <span className="type-caption block text-graphite">
              {me.name}, {me.email}. Viene del inicio de sesión de Hiberus.
            </span>
          </dd>
        </dl>
      </Sheet>
    </Sheets>
  );
}

const capital = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

// ---- Dispositivos

function DevicesTab(props: { devices: readonly Device[]; loading: boolean; now: Date }) {
  const [adding, setAdding] = useState(props.devices.length === 0 && !props.loading);
  const [open, setOpen] = useState<string | null>(
    () => props.devices.find((d) => isProblem(deviceState(d, props.now)))?.id ?? null,
  );
  const [removed, setRemoved] = useState<string | null>(null);
  const origin = window.location.origin;
  return (
    <Sheet
      title="Tus dispositivos"
      aside={
        <Button onClick={() => setAdding((a) => !a)}>
          {adding ? "Cerrar" : "Añadir un dispositivo"}
        </Button>
      }
    >
      {adding ? (
        <div className="mb-6 flex flex-col gap-2 rounded-md bg-paper p-4">
          <span className="type-caption text-graphite">
            En el dispositivo nuevo, pega esto en una terminal:
          </span>
          <code className="mono break-all">curl -fsSL {origin}/install.sh | bash</code>
          <span className="type-caption text-graphite">
            En Windows, en PowerShell:{" "}
            <code className="mono text-ink">irm {origin}/install.ps1 | iex</code>. Aparecerá aquí en
            cuanto envíe su primera señal.
          </span>
        </div>
      ) : null}
      {props.loading ? (
        <p className="text-graphite">Cargando…</p>
      ) : props.devices.length === 0 ? (
        <p className="type-title font-normal">Todavía no tienes ningún dispositivo.</p>
      ) : (
        <ul className="flex flex-col">
          {props.devices.map((d, i) => (
            <DeviceItem
              key={d.id}
              device={d}
              devices={props.devices}
              now={props.now}
              open={open === d.id}
              last={i === props.devices.length - 1}
              onToggle={() => setOpen((o) => (o === d.id ? null : d.id))}
              onRemoved={() => setRemoved(d.label)}
            />
          ))}
        </ul>
      )}
      <div role="status" aria-live="polite">
        {removed ? (
          <p className="mt-4 rounded-sm bg-highlighter-soft px-3 py-2">
            {removed} quitado. Si lo vuelves a instalar, aparecerá como dispositivo nuevo.
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}

function DeviceItem(props: {
  device: Device;
  devices: readonly Device[];
  now: Date;
  open: boolean;
  last: boolean;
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
    <li className={cn(!props.last && "border-b border-rule")}>
      <button
        type="button"
        aria-expanded={props.open}
        aria-controls={panelId}
        onClick={props.onToggle}
        className="flex w-full cursor-pointer flex-wrap items-center gap-x-6 gap-y-1 py-3 text-left hover:bg-hover-veil"
      >
        <span className="flex min-w-0 flex-[1_1_220px] flex-col">
          <span className="font-strong">{device.label}</span>
          <span className="type-caption text-graphite">{deviceMeta(device, now)}</span>
        </span>
        <span
          className={cn("type-caption whitespace-nowrap", problem ? "pencil-red" : "text-graphite")}
        >
          {deviceStateText(state)}
        </span>
        <span
          aria-hidden
          className={cn("text-graphite transition-transform", props.open && "rotate-90")}
        >
          ›
        </span>
      </button>
      {props.open ? (
        <div id={panelId} className="pb-5">
          {collectors.length > 0 ? (
            <ul aria-label={`Herramientas de ${device.label}`} className="flex flex-col">
              {collectors.map((c) => {
                const s = collectorState(c);
                return (
                  <li
                    key={c.toolKind}
                    className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto] border-b border-dashed border-rule py-2 @max-[760px]:grid-cols-1"
                  >
                    <span className="pr-4">{collectorName(c)}</span>
                    <span className="type-caption pr-4 text-graphite">
                      {collectorSource(c.toolKind)}
                    </span>
                    <span
                      className={cn(
                        "type-caption num @max-[760px]:text-left",
                        s.problem ? "pencil-red" : "text-graphite",
                      )}
                    >
                      {s.text}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="type-caption text-graphite">
              {device.status
                ? "No ha encontrado ninguna herramienta de IA."
                : "Aún no ha enviado su primera señal."}
            </p>
          )}
          {device.status ? (
            <p className="type-caption mt-3 text-graphite">{discardedNote(device)}</p>
          ) : null}
          {offline ? (
            <Note>
              Si está encendido, ejecuta <code className="mono">forge doctor</code> en una terminal
              {device.os === "windows" ? " de Windows" : ""}.
              {other ? ` Tu ${other.label} sí envía.` : ""}
            </Note>
          ) : null}
          {state.kind === "paused"
            ? state.collectors.map((c) => (
                <div key={c.toolKind}>
                  <Note>{pausedNote(c)}</Note>
                  <p className="type-caption mt-2 max-w-[640px] text-graphite">
                    Si quieres ayudar, ejecuta{" "}
                    <code className="mono text-ink">forge debug schema --tool {c.toolKind}</code> y
                    adjunta el fichero a la incidencia: solo guarda nombres de campos, ningún dato.
                  </p>
                </div>
              ))
            : null}
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-3">
            {askRemove ? (
              <>
                <span className="type-caption basis-full text-graphite">
                  Dejará de enviar y su uso pendiente se perderá. Lo ya recibido se queda.
                </span>
                <Button
                  variant="danger"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate()}
                >
                  Quitar {device.label}
                </Button>
                <Button variant="link" onClick={() => setAskRemove(false)}>
                  Mantener
                </Button>
                {remove.error ? (
                  <span className="pencil-red type-caption basis-full">
                    {problemText(remove.error, "No se pudo quitar el dispositivo.")}
                  </span>
                ) : null}
              </>
            ) : (
              <Button variant="link" onClick={() => setAskRemove(true)}>
                Quitar dispositivo
              </Button>
            )}
          </div>
        </div>
      ) : null}
    </li>
  );
}

function Note(props: { children: ReactNode }) {
  return <p className="mt-3 max-w-[640px]">{props.children}</p>;
}

// ---- Privacidad (D59, D79)

const FIELDS: readonly [string, string, string][] = [
  [
    "occurredAt",
    "2026-12-18T10:31:22Z",
    "Cuándo. Con esto se sabe de qué día es y cuánto duró tu actividad.",
  ],
  [
    "deviceId",
    "0193…",
    "Desde qué dispositivo. Tu nombre no va en el evento: sale de tu inicio de sesión.",
  ],
  ["tool", "claude_code 2.1.341", "Qué herramienta y qué versión."],
  ["model", "claude-sonnet-5-5", "Qué modelo. De él sale el precio."],
  [
    "tokens",
    "entrada 1.200, salida 830, caché 56.100",
    "Cuánto se usó. Son cantidades: no dicen nada de lo que escribiste.",
  ],
  [
    "initiator",
    "user",
    "Si la llamada la pediste tú, la lanzó el agente o un subagente, o resumió la conversación. Con esto se cuentan tus turnos.",
  ],
  ["effort", "high", "El nivel de razonamiento que tenía el modelo."],
  ["reported.costUsd", "0,0311", "El coste que da la propia herramienta, cuando lo da."],
  [
    "context.repo",
    "github.com/hiberus/picking",
    "En qué repositorio estabas. Con él se encuentra la rama.",
  ],
  [
    "context.branch",
    "56-pantalla-login",
    "La rama. Lleva a su issue de GitHub y, por su campo «Redmine», a la tarea.",
  ],
  [
    "context.path",
    "~/dev/picking/web",
    "La carpeta, contada desde tu carpeta personal. Sirve para agrupar en Horas los usos sin tarea. Nunca lleva tu usuario.",
  ],
  ["session.title", "null", "Siempre vacío: el título de la sesión no se envía."],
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
  ["Tú", "Todo tu detalle: cada uso, cada día, a qué tarea fue y tus issues."],
  [
    "Todo el área",
    "Totales por cliente y proyecto, y lo normal de cada tipo de issue en Equipo. Sin nombres.",
  ],
  [
    "Managers",
    "Todo, también por persona: tu detalle, tus issues y la comparación con el resto del equipo. Lo usan para revisar el gasto, cerrar el mes y decidir cómo trabajamos.",
  ],
  [
    "Quien vea la PR en GitHub",
    "El coste total, por herramienta, y la mediana de su tipo de issue. Sin nombres.",
  ],
];

function PrivacyTab() {
  const [raw, setRaw] = useState(false);
  return (
    <Sheets>
      <Sheet title="Qué recoge Forge">
        <div className="grid grid-cols-2 gap-8 @max-[760px]:grid-cols-1">
          <div>
            <h3 className="font-strong">Lo que recoge</h3>
            <ul className="mt-2 list-disc pl-5">
              <li>Herramienta, modelo, tokens y coste</li>
              <li>Repositorio, rama y carpeta</li>
              <li>Hora y dispositivo</li>
              <li>
                Si cada llamada la pediste tú o la lanzó el agente, y el nivel de razonamiento
              </li>
              <li>De GitHub y Redmine, solo recuentos, estados y fechas de issues, PR y tareas</li>
            </ul>
          </div>
          <div>
            <h3 className="font-strong">Lo que nunca lee ni envía</h3>
            <ul className="mt-2 list-disc pl-5">
              <li>Tus prompts</li>
              <li>Las respuestas del modelo</li>
              <li>Tu código, tus diffs y tus documentos</li>
              <li>Los títulos de tus sesiones</li>
              <li>Los textos de PR, revisiones, commits y notas de Redmine</li>
            </ul>
          </div>
        </div>
      </Sheet>
      <Sheet
        title="Un uso de IA, tal cual sale de tu dispositivo"
        aside={
          <Button onClick={() => setRaw((r) => !r)}>{raw ? "Ver explicado" : "Ver el JSON"}</Button>
        }
      >
        <p className="type-caption mb-3 text-graphite">
          Todo lo que Forge recibe de un uso de Claude Code (ejemplo).
        </p>
        {raw ? (
          <pre className="mono type-caption overflow-x-auto rounded-md bg-paper p-4">{RAW}</pre>
        ) : (
          <ul className="flex flex-col">
            {FIELDS.map(([field, value, note], i) => (
              <li
                key={field}
                className={cn(
                  "grid grid-cols-[180px_minmax(0,1fr)_minmax(0,1.4fr)] gap-x-4 py-2 @max-[760px]:grid-cols-1",
                  i < FIELDS.length - 1 && "border-b border-rule",
                )}
              >
                <span className="mono">{field}</span>
                <span className="mono truncate text-graphite">{value}</span>
                <span className="pencil type-caption">{note}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="pencil type-caption mt-4">
          No hay ningún campo para el texto de la conversación: no se omite al enviar, es que Forge
          no lo lee.
        </p>
      </Sheet>
      <Sheet title="Quién ve qué">
        <ul className="flex flex-col">
          {WHO.map(([who, what], i) => (
            <li
              key={who}
              className={cn(
                "grid grid-cols-[220px_minmax(0,1fr)] gap-x-4 py-2 @max-[760px]:grid-cols-1",
                i < WHO.length - 1 && "border-b border-rule",
              )}
            >
              <span className="font-strong">{who}</span>
              <span>{what}</span>
            </li>
          ))}
        </ul>
        <p className="pencil type-caption mt-4">
          En un proyecto o una herramienta que solo usa una persona, se puede adivinar quién es.
        </p>
      </Sheet>
    </Sheets>
  );
}
