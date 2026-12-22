import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Check, Copy } from "lucide-react";
import { type ReactNode, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp, useMe } from "../app-context.tsx";
import { DayBars } from "../components/day-bars.tsx";
import { Empty, Loading, PageHeader, Section } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { Segmented } from "../components/ui/segmented.tsx";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarHeader,
  SidebarItem,
  SidebarTrigger,
} from "../components/ui/sidebar.tsx";
import { Brand, Frame, Main, MobileBar } from "../layout/app-shell.tsx";
import { cn } from "../lib/utils.ts";
import { isoDay, madridDate } from "../locale.ts";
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
} from "./onboarding-model.ts";
import { KEY_QUERY, RedmineKeyForm, useRedmineKey } from "./redmine-key.tsx";
import { Points } from "./settings.tsx";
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
  if (!onboarding) return null;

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
      <MobileBar place={`Primeros pasos, ${step} de ${STEPS.length}`} />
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
            // En el último ya no queda nada que dejar para luego.
            step === STEPS.length ? null : (
              <Button variant="link" className="flex-none!" onClick={() => void later()}>
                Terminar más tarde
              </Button>
            )
          }
        />
      </Main>
    </Frame>
  );
}

/** Los pasos en el sitio del menú: hechos con ✓ y, los que aún no tocan, bloqueados. */
function StepsNav(props: {
  onboarding: Onboarding;
  current: StepNumber;
  limit: StepNumber;
  onGo: (n: StepNumber) => void;
}) {
  return (
    <Sidebar label="Primeros pasos">
      <SidebarHeader>
        <span className="px-2 group-data-[state=collapsed]:hidden">
          <Brand />
        </span>
        <SidebarTrigger className="max-md:hidden" />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup label="Primeros pasos">
          {STEPS.map((s, i) => {
            const n = (i + 1) as StepNumber;
            const done = props.onboarding.steps[s.key];
            return (
              <SidebarItem
                key={s.key}
                active={n === props.current}
                label={s.label}
                icon={
                  <span
                    className={cn(
                      "type-tick flex size-5 flex-none items-center justify-center rounded-sm font-strong",
                      done ? "bg-ink text-on-ink" : "shadow-[inset_0_0_0_1px_var(--graphite)]",
                    )}
                  >
                    {done ? "✓" : n}
                    {done ? <span className="sr-only">Hecho:</span> : null}
                  </span>
                }
              >
                <button
                  type="button"
                  disabled={n > props.limit}
                  aria-current={n === props.current ? "step" : undefined}
                  onClick={() => props.onGo(n)}
                />
              </SidebarItem>
            );
          })}
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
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
      context={`Paso ${props.n} de ${STEPS.length}`}
      title={title}
      lead={lead}
      actions={props.later}
    />
  );
  switch (props.n) {
    case 1:
      return (
        <>
          {header(
            "Antes de empezar",
            "Forge anota cuánto cuesta tu uso de IA y a qué tarea va, para que no lo apuntes tú.",
          )}
          <IntroStep onContinue={props.onIntro} />
        </>
      );
    case 2:
      return (
        <>
          {header("Instala Forge en tu dispositivo", "Un comando, sin permisos de administrador.")}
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
          {header("Conecta Redmine", "Con tu clave, las horas que confirmes llegan a Redmine.")}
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
    <Section title="Qué recoge Forge">
      <div className="grid gap-6 @xl:grid-cols-2">
        <Points
          title="Recoge"
          points={[
            "Herramienta, modelo, tokens y coste",
            "Repositorio, rama y carpeta",
            "Hora y dispositivo",
          ]}
        />
        <Points
          title="Nunca lee ni envía"
          points={["Tus prompts", "Las respuestas del modelo", "Tu código y tus documentos"]}
        />
      </div>
      <Foot note="Tu detalle lo ves tú y los managers. El resto del equipo ve totales sin nombres.">
        <Button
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
    </Section>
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
    <Section
      title="Pega esto en una terminal"
      aside={
        <Segmented
          label="Sistema operativo"
          value={os}
          options={[
            { id: "unix", label: "macOS, Linux y WSL" },
            { id: "windows", label: "Windows" },
          ]}
          onChange={(id) => {
            setOs(id);
            setCopied(false);
          }}
        />
      }
    >
      <div className="flex flex-wrap items-center gap-3 rounded-md bg-paper p-3">
        <code className="mono min-w-0 flex-[1_1_240px] break-all">{command}</code>
        <Button
          onClick={() => {
            void navigator.clipboard?.writeText(command).catch(() => {});
            setCopied(true);
          }}
        >
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? "Copiado" : "Copiar"}
        </Button>
      </div>
      {ready ? (
        <div role="status" className="mt-4">
          <p className="font-strong">{connectedText(connected)}</p>
          {tools.length > 0 ? (
            <ul aria-label="Herramientas detectadas" className="text-graphite">
              {tools.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <Foot note="¿Más dispositivos? Repite el comando en cada uno.">
        <Button variant="primary" disabled={!ready} onClick={props.onNext}>
          {ready ? "Continuar" : "Esperando a tu dispositivo…"}
        </Button>
      </Foot>
    </Section>
  );
}

// ---- 3 · Conecta Redmine

function RedmineStep(props: { onNext: () => void }) {
  const key = useRedmineKey();
  const queryClient = useQueryClient();
  const saved = key.query.data && key.state === "ok" ? key.query.data : null;
  const done = saved || key.state === "unavailable";
  return (
    <Section title="Tu clave de Redmine">
      {key.query.isPending ? (
        <Loading />
      ) : key.state === "unavailable" ? (
        <Empty message="Este servidor no está conectado a Redmine: puedes seguir." />
      ) : saved ? (
        <Empty message={`Clave guardada: entras en Redmine como ${saved.login}.`} />
      ) : (
        <>
          {key.state === "invalid" ? (
            <p className="mb-3 text-red-pencil">Redmine rechazó la que tenías guardada.</p>
          ) : null}
          <RedmineKeyForm
            onSaved={() => void queryClient.invalidateQueries({ queryKey: KEY_QUERY })}
          />
        </>
      )}
      <Foot>
        {done ? null : (
          <Button variant="ghost" onClick={props.onNext}>
            Lo haré más tarde
          </Button>
        )}
        <Button variant="primary" disabled={!done} onClick={props.onNext}>
          Continuar
        </Button>
      </Foot>
    </Section>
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
      <Section title={monthTitle(today)} aside={monthAside(state, summary.active)}>
        <DayBars label="Horas de cada día" bars={monthStrip(today, list)} height={104} />
        <Foot
          note={
            state === "done"
              ? undefined
              : state === "running"
                ? "Los días aparecen a medida que llegan."
                : state === "unknown"
                  ? "Tu versión de Forge no informa del avance: ejecuta forge update."
                  : "Empezará con la primera señal de tu dispositivo."
          }
        >
          {state === "done" || state === "unknown" ? (
            <>
              <Button asChild>
                <Link to="/" search={{}}>
                  Ir a Tu trabajo
                </Link>
              </Button>
              {summary.firstDay ? (
                <Button asChild variant="primary">
                  <Link to="/timesheet" search={{ day: summary.firstDay }}>
                    Revisar el primer día
                  </Link>
                </Button>
              ) : null}
            </>
          ) : null}
        </Foot>
      </Section>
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

/** Pie de la hoja: una nota y, a la derecha, seguir. */
function Foot(props: { note?: string | undefined; children: ReactNode }) {
  return (
    <div className="mt-5 flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
      <p role="status" className="type-caption min-w-0 flex-[1_1_200px] text-graphite">
        {props.note}
      </p>
      <div className="flex gap-2 @max-xl:w-full @max-xl:flex-col-reverse">{props.children}</div>
    </div>
  );
}
