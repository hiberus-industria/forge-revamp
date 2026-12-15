import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp, useMe } from "../app-context.tsx";
import { EmptyState, PageHeader, Sheet } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { Frame, Main } from "../layout/app-shell.tsx";
import { cn } from "../lib/utils.ts";
import { type CivilDate, isoDay, madridDate } from "../locale.ts";
import {
  connectedDevices,
  connectedText,
  defaultOs,
  firstPending,
  type InstallOs,
  installCommand,
  type MonthState,
  monthDoneLead,
  monthState,
  monthStrip,
  monthSummary,
  monthTitle,
  type Onboarding,
  reachable,
  STEPS,
  type StepNumber,
  type StripCell,
} from "./onboarding-model.ts";
import { KEY_QUERY, RedmineKeyForm, useRedmineKey } from "./redmine-key.tsx";
import { collectorName, type Device } from "./settings-model.ts";

/** Mientras se espera al CLI (primer heartbeat, fin de la recuperación) se pregunta cada 3 s. */
const POLL_MS = 3_000;

const DEVICES_QUERY = ["me", "devices"] as const;

/**
 * Primeros pasos (`/onboarding`, visual-direction § Primeros pasos, D168, D169): ruta propia con
 * los cuatro pasos en la columna. La SPA refleja lo que hace el CLI: cada paso se completa desde
 * donde se haga y la página avanza sola con el primer heartbeat, la clave y la recuperación.
 */
export function OnboardingScreen() {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const initial = useMe();
  const [step, setStep] = useState<StepNumber>(() =>
    initial.data ? firstPending(initial.data.onboarding.steps) : 1,
  );
  const [visited, setVisited] = useState<StepNumber>(step);
  const waiting = step === 2 || step === 4;
  const me = useMe(waiting ? POLL_MS : undefined);
  const onboarding = me.data?.onboarding;
  const devices = useQuery({
    queryKey: DEVICES_QUERY,
    queryFn: async () => unwrap(await api.GET("/v1/me/devices")).items,
    refetchInterval: waiting ? POLL_MS : false,
  });
  const mark = useMutation({
    mutationFn: async (body: { intro?: true; dismissed?: true }) =>
      unwrap(await api.PATCH("/v1/me/onboarding", { body })),
    onSuccess: (next) =>
      queryClient.setQueryData(["me"], (old: typeof me.data) =>
        old ? { ...old, onboarding: next } : old,
      ),
  });
  if (!onboarding) return <Frame>{null}</Frame>;

  const limit = reachable(onboarding.steps, visited);
  const go = (n: StepNumber) => {
    if (n > limit && n > visited + 1) return;
    setStep(n);
    setVisited((v) => (n > v ? n : v));
  };
  const later = async () => {
    await mark.mutateAsync({ dismissed: true });
    await navigate({ to: "/" });
  };

  return (
    <Frame>
      <StepsNav onboarding={onboarding} current={step} limit={limit} onGo={go} />
      <Main>
        <Step
          n={step}
          onboarding={onboarding}
          devices={devices.data ?? []}
          onNext={() => go((step + 1) as StepNumber)}
          onIntro={async () => {
            await mark.mutateAsync({ intro: true });
            go(2);
          }}
          later={
            <Button variant="link" className="type-caption self-end" onClick={() => void later()}>
              Terminar más tarde
            </Button>
          }
        />
      </Main>
    </Frame>
  );
}

/** Columna de pasos: hechos en tinta con ✓, el actual subrayado, los futuros a lápiz y bloqueados. */
function StepsNav(props: {
  onboarding: Onboarding;
  current: StepNumber;
  limit: StepNumber;
  onGo: (n: StepNumber) => void;
}) {
  // En móvil la columna es una fila que se desplaza: el paso actual siempre a la vista.
  const currentRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (props.current) currentRef.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [props.current]);
  return (
    <nav
      aria-label="Primeros pasos"
      className="flex flex-[0_0_240px] flex-col gap-7 px-6 py-9 @max-[760px]:sticky @max-[760px]:top-0 @max-[760px]:z-10 @max-[760px]:flex-[1_1_100%] @max-[760px]:flex-row @max-[760px]:items-center @max-[760px]:gap-5 @max-[760px]:overflow-x-auto @max-[760px]:bg-paper @max-[760px]:px-4 @max-[760px]:py-3 @max-[760px]:whitespace-nowrap @max-[760px]:[mask-image:linear-gradient(90deg,#000_82%,transparent)] @max-[760px]:[scrollbar-width:none]"
    >
      <Link to="/" className="type-brand no-underline @max-[760px]:mr-1 @max-[760px]:text-xl">
        forge
      </Link>
      <div className="flex flex-col gap-0.5 @max-[760px]:flex-row @max-[760px]:items-center">
        <span className="type-caption py-1 text-graphite @max-[760px]:hidden">Primeros pasos</span>
        <ol className="flex flex-col gap-0.5 @max-[760px]:flex-row @max-[760px]:gap-4 @max-[760px]:pr-16">
          {STEPS.map((s, i) => {
            const n = (i + 1) as StepNumber;
            const done = props.onboarding.steps[s.key];
            const current = n === props.current;
            return (
              <li key={s.key}>
                <button
                  ref={current ? currentRef : undefined}
                  type="button"
                  disabled={n > props.limit}
                  aria-current={current ? "step" : undefined}
                  onClick={() => props.onGo(n)}
                  className={cn(
                    "pen flex cursor-pointer items-baseline gap-3 border-0 bg-transparent py-1.5 text-left disabled:cursor-default @max-[760px]:py-2.5",
                    done || current ? "ink" : "pencil",
                    current && "font-strong",
                  )}
                >
                  <span className="type-caption w-4 flex-none text-center font-strong">
                    {done ? "✓" : n}
                  </span>
                  <span className={current ? "highlight-label" : undefined}>{s.label}</span>
                  {done ? <span className="sr-only">(hecho)</span> : null}
                </button>
              </li>
            );
          })}
        </ol>
      </div>
      <span className="type-caption mt-auto text-graphite @max-[760px]:hidden">
        Te llevará unos 5 minutos.
      </span>
    </nav>
  );
}

function Step(props: {
  n: StepNumber;
  onboarding: Onboarding;
  devices: readonly Device[];
  onNext: () => void;
  onIntro: () => Promise<void>;
  later: ReactNode;
}) {
  const header = (title: string, lead: string) => (
    <PageHeader
      context={`Primeros pasos, paso ${props.n} de 4`}
      title={title}
      lead={lead}
      action={props.later}
    />
  );
  switch (props.n) {
    case 1:
      return (
        <>
          {header(
            "Antes de empezar",
            "Forge anota cuánto cuesta tu uso de IA y a qué tarea va, para que no tengas que apuntarlo.",
          )}
          <IntroStep onContinue={props.onIntro} />
        </>
      );
    case 2:
      return (
        <>
          {header(
            "Instala Forge en tu dispositivo",
            "Un comando en una terminal. No pide permisos de administrador.",
          )}
          <InstallStep
            devices={props.devices}
            installed={props.onboarding.steps.install}
            onNext={props.onNext}
          />
        </>
      );
    case 3:
      return (
        <>
          {header(
            "Conecta Redmine",
            "Con tu clave, Forge envía a Redmine las horas que confirmas.",
          )}
          <RedmineStep onNext={props.onNext} />
        </>
      );
    case 4:
      return <MonthStep header={header} onboarding={props.onboarding} devices={props.devices} />;
  }
}

// ---- 1 · Antes de empezar

function IntroStep(props: { onContinue: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Sheet title="Qué recoge Forge">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(280px,1fr))] gap-x-12 gap-y-6">
        <div>
          <h3 className="mb-2 font-strong">Lo que recoge</h3>
          <ul className="list-disc pl-5">
            <li>Herramienta, modelo, tokens y coste</li>
            <li className="mt-1">Repositorio, rama y carpeta</li>
            <li className="mt-1">Hora y dispositivo</li>
          </ul>
        </div>
        <div>
          <h3 className="mb-2 font-strong">Lo que nunca lee ni envía</h3>
          <ul className="list-disc pl-5">
            <li>Tus prompts</li>
            <li className="mt-1">Las respuestas del modelo</li>
            <li className="mt-1">Tu código y tus documentos</li>
          </ul>
        </div>
      </div>
      <Foot>
        <p className="type-caption flex-[1_1_280px] text-graphite">
          Tu detalle lo ves tú y los managers. El resto del equipo ve totales sin nombres.
        </p>
        <Button
          size="lg"
          variant="primary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void props.onContinue().finally(() => setBusy(false));
          }}
        >
          Entendido, continuar
        </Button>
      </Foot>
    </Sheet>
  );
}

// ---- 2 · Instala Forge

function InstallStep(props: {
  devices: readonly Device[];
  installed: boolean;
  onNext: () => void;
}) {
  const [os, setOs] = useState<InstallOs>(() => defaultOs(navigator.userAgent));
  const [copied, setCopied] = useState(false);
  const command = installCommand(os, window.location.origin);
  const connected = connectedDevices(props.devices);
  const tools = [
    ...new Set(
      connected
        .flatMap((d) => d.status?.collectors ?? [])
        .filter((c) => c.detected)
        .map(collectorName),
    ),
  ];
  const ready = props.installed && connected.length > 0;
  return (
    <Sheet
      title="Pega esto en una terminal"
      aside={
        <div role="tablist" aria-label="Sistema operativo" className="flex flex-wrap gap-1">
          {(
            [
              ["unix", "macOS, Linux y WSL"],
              ["windows", "Windows"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={os === id}
              onClick={() => {
                setOs(id);
                setCopied(false);
              }}
              className={cn(
                "h-10 cursor-pointer rounded-md border-0 px-3.5 text-base text-ink",
                os === id
                  ? "bg-highlighter font-strong"
                  : "bg-transparent shadow-[inset_0_0_0_1px_var(--rule)]",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      }
    >
      <div className="flex items-center gap-3 rounded-md bg-paper py-2 pr-2 pl-4 shadow-[inset_0_0_0_1px_var(--rule)]">
        <code className="mono type-caption min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-ink">
          {command}
        </code>
        <Button
          variant={copied ? "secondary" : "primary"}
          onClick={() => {
            void navigator.clipboard?.writeText(command).catch(() => {});
            setCopied(true);
          }}
        >
          {copied ? "Copiado" : "Copiar"}
        </Button>
      </div>
      <div role="status" aria-live="polite" className="mt-6">
        <p className={cn("type-title font-normal", ready ? "ink" : "pencil")}>
          {ready
            ? connectedText(connected)
            : copied
              ? "Esperando a tu dispositivo…"
              : connectedText([])}
        </p>
        {ready && tools.length > 0 ? (
          <>
            <p className="type-caption mt-3 text-graphite">Herramientas detectadas:</p>
            <ul className="mt-2 flex flex-wrap gap-2">
              {tools.map((t) => (
                <li
                  key={t}
                  className="type-caption rounded-md px-2.5 py-1 shadow-[inset_0_0_0_1px_var(--rule)]"
                >
                  {t}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
      <Foot>
        <p className="type-caption flex-[1_1_280px] text-graphite">
          ¿Más dispositivos? Repite el comando en cada uno.
        </p>
        <Button size="lg" variant="primary" disabled={!ready} onClick={props.onNext}>
          {ready ? "Continuar" : "Esperando a tu dispositivo…"}
        </Button>
      </Foot>
    </Sheet>
  );
}

// ---- 3 · Conecta Redmine

function RedmineStep(props: { onNext: () => void }) {
  const key = useRedmineKey();
  const queryClient = useQueryClient();
  const saved = key.query.data && key.state === "ok" ? key.query.data : null;
  return (
    <Sheet title="Tu clave de Redmine" aside="Está en Redmine › Mi cuenta. Se guarda cifrada.">
      {key.query.isPending ? (
        <p className="text-graphite">Cargando…</p>
      ) : key.state === "unavailable" ? (
        <EmptyState
          message="Este servidor de Forge no está conectado a Redmine."
          why="No hace falta tu clave: puedes seguir."
        />
      ) : saved ? (
        <EmptyState
          message={`Tu clave ya está guardada: entras en Redmine como ${saved.login}.`}
          why="La puedes cambiar cuando quieras en Ajustes › Cuenta."
        />
      ) : (
        <>
          {key.state === "invalid" ? (
            <p className="pencil-red type-caption mb-3">
              Redmine rechazó la clave que tenías guardada. Pega la de ahora.
            </p>
          ) : null}
          <RedmineKeyForm
            onSaved={() => void queryClient.invalidateQueries({ queryKey: KEY_QUERY })}
          />
        </>
      )}
      <Foot>
        {saved || key.state === "unavailable" ? (
          <span />
        ) : (
          <Button variant="link" onClick={props.onNext}>
            Lo haré más tarde
          </Button>
        )}
        <Button
          size="lg"
          variant="primary"
          disabled={!saved && key.state !== "unavailable"}
          onClick={props.onNext}
        >
          Continuar
        </Button>
      </Foot>
    </Sheet>
  );
}

// ---- 4 · Tu mes

function MonthStep(props: {
  header: (title: string, lead: string) => ReactNode;
  onboarding: Onboarding;
  devices: readonly Device[];
}) {
  const { api } = useApp();
  const today = madridDate(new Date());
  const from = isoDay({ ...today, day: 1 });
  const to = isoDay(today);
  const state = monthState(props.onboarding.steps.month, props.devices);
  const month = useQuery({
    queryKey: ["timesheets", from, to],
    queryFn: async () =>
      unwrap(await api.GET("/v1/me/timesheets", { params: { query: { from, to } } })).days,
    refetchInterval: state === "done" ? false : POLL_MS,
  });
  const list = month.data ?? [];
  const summary = monthSummary(list);
  const { title, lead } = monthTexts(state, summary);
  return (
    <>
      {props.header(title, lead)}
      <Sheet title={monthTitle(today)} aside={monthAside(state, summary.active)}>
        <MonthStrip today={today} cells={monthStrip(today, list)} />
        <Foot>
          <p
            role="status"
            aria-live="polite"
            className="type-caption flex-[1_1_280px] text-graphite"
          >
            {state === "done"
              ? "Recuperación terminada."
              : state === "running"
                ? "Recuperando… los días aparecen a medida que llegan."
                : state === "unknown"
                  ? "Tu versión de Forge no informa del avance: actualízala con forge update."
                  : "Empezará cuando tu dispositivo envíe su primera señal."}
          </p>
          {state === "done" || state === "unknown" ? (
            <span className="flex flex-wrap gap-3">
              <Button asChild size="lg">
                <Link to="/">Ir a Tu trabajo</Link>
              </Button>
              {summary.firstDay ? (
                <Button asChild size="lg" variant="primary">
                  <Link to="/timesheet" search={{ day: summary.firstDay }}>
                    Revisar el primer día
                  </Link>
                </Button>
              ) : null}
            </span>
          ) : null}
        </Foot>
      </Sheet>
    </>
  );
}

const monthTexts = (
  state: MonthState,
  summary: ReturnType<typeof monthSummary>,
): { title: string; lead: string } =>
  state === "done"
    ? { title: "Tu mes, listo para revisar", lead: monthDoneLead(summary) }
    : { title: "Recuperando tu mes", lead: "Leyendo lo que tus herramientas guardaron este mes." };

const monthAside = (state: MonthState, active: number): string => {
  const days = active === 1 ? "1 día con actividad" : `${active} días con actividad`;
  return state === "done" ? `${days} recuperados.` : `${days} por ahora`;
};

/** Alto de la tira en px (120 px, como el prototipo). */
const STRIP_MAX = 112;

function MonthStrip(props: { today: CivilDate; cells: readonly StripCell[] }) {
  return (
    <div aria-hidden="true">
      <div className="grid h-[120px] grid-cols-[repeat(31,minmax(0,1fr))] items-end gap-1">
        {props.cells.map((cell) =>
          cell.kind === "active" ? (
            <span
              key={cell.n}
              className="hatch block w-full rounded-t-[2px] transition-[height] duration-400 motion-reduce:transition-none"
              style={{ height: `${Math.round(cell.height * STRIP_MAX)}px` }}
            />
          ) : cell.kind === "empty" ? (
            <span key={cell.n} className="block h-0.5 w-full bg-rule" />
          ) : (
            <span key={cell.n} className="block w-full border-t-2 border-dashed border-rule" />
          ),
        )}
      </div>
      <div className="mt-1.5 grid grid-cols-[repeat(31,minmax(0,1fr))] gap-1 border-t border-rule pt-1">
        {props.cells.map((cell) => (
          <span
            key={cell.n}
            className={cn(
              "type-day-number rounded-[2px] text-center",
              cell.isToday ? "highlight-label text-ink" : "text-graphite @max-[760px]:invisible",
            )}
          >
            {cell.n}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Pie de la hoja: la explicación a la izquierda y la acción a la derecha. */
function Foot(props: { children: ReactNode }) {
  return (
    <div className="mt-6 flex flex-wrap items-center justify-between gap-x-8 gap-y-4">
      {props.children}
    </div>
  );
}
