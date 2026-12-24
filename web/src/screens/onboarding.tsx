import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { unwrap } from "../api/client.ts";
import { reading } from "../api/reading.ts";
import { useApp, useMe } from "../app-context.tsx";
import { DayBars } from "../components/day-bars.tsx";
import { InstallGuide } from "../components/install-guide.tsx";
import { Empty, LoadFailed, Loading, Section } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { toast } from "../components/ui/toast.tsx";
import { StepsShell } from "../layout/steps-shell.tsx";
import { isoDay, madridDate } from "../locale.ts";
import { problemText } from "./catalog-queries.ts";
import {
  connectedDevices,
  connectedText,
  firstPending,
  type MonthState,
  monthState,
  monthStrip,
  monthSummary,
  monthTexts,
  monthTitle,
  reachable,
  STEPS,
  type StepNumber,
} from "./onboarding-model.ts";
import { KEY_QUERY, RedmineKeyForm, useRedmineKey } from "./redmine-key.tsx";
import { Points } from "./settings.tsx";
import { collectorName, type Device } from "./settings-model.ts";

/** Mientras se espera al CLI (primer heartbeat, fin de la recuperación) se pregunta cada 3 s. */
const POLL_MS = 3_000;

/** Sin nada leído y con fallo se deja de preguntar: lo dice la hoja, con «Reintentar» (D220). */
const poll = (query: { state: { data: unknown; error: Error | null } }): number | false =>
  query.state.data === undefined && query.state.error ? false : POLL_MS;

const DEVICES_QUERY = ["me", "devices"] as const;

/**
 * Primeros pasos (`/onboarding`, visual-direction § Primeros pasos, D168, D169, D221): ruta y
 * marco propios, sin el menú de la app. La SPA refleja lo que hace el CLI: cada paso se completa desde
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
    // En «Tu mes» solo afinan la nota: ahí se sigue preguntando aunque fallen.
    refetchInterval: step === 2 ? poll : waiting ? POLL_MS : false,
  });
  const mark = useMutation({
    mutationFn: async (body: { intro?: true; dismissed?: true }) =>
      unwrap(await api.PATCH("/v1/me/onboarding", { body })),
    onSuccess: (next) =>
      queryClient.setQueryData(["me"], (old: typeof me.data) =>
        old ? { ...old, onboarding: next } : old,
      ),
    onError: (error) => toast(problemText(error, "No se pudo guardar. Prueba otra vez."), true),
  });
  const known = reading(devices);
  const month = useMonth(step === 4, onboarding?.steps.month ?? false, known.data);
  if (!onboarding) return null;

  const limit = reachable(onboarding.steps, visited);
  const go = (n: StepNumber) => {
    if (n > limit && n > visited + 1) return;
    setStep(n);
    setVisited((v) => (n > v ? n : v));
  };
  const later = () =>
    mark.mutate({ dismissed: true }, { onSuccess: () => void navigate({ to: "/" }) });

  const shell = (title: string, lead: string, children: ReactNode) => (
    <StepsShell
      label="Primeros pasos"
      steps={STEPS.map((s, i) => ({
        ...s,
        done: onboarding.steps[s.key],
        locked: i + 1 > limit,
      }))}
      current={step - 1}
      onGo={(i) => go((i + 1) as StepNumber)}
      exit={
        // En el último ya no queda nada que dejar para luego.
        step === STEPS.length ? null : (
          <Button variant="ghost" disabled={mark.isPending} onClick={later}>
            Terminar más tarde
          </Button>
        )
      }
      title={title}
      lead={lead}
    >
      {children}
    </StepsShell>
  );
  const next = () => go((step + 1) as StepNumber);
  switch (step) {
    case 1:
      return shell(
        "Antes de empezar",
        "Forge anota cuánto cuesta tu uso de IA y a qué tarea va, para que no lo apuntes tú.",
        <IntroStep
          busy={mark.isPending}
          onContinue={() => mark.mutate({ intro: true }, { onSuccess: () => go(2) })}
        />,
      );
    case 2:
      return shell(
        "Instala Forge en tu dispositivo",
        "Un comando, sin permisos de administrador.",
        <InstallStep
          devices={known.data ?? []}
          failed={known.failed}
          onRetry={() => void devices.refetch()}
          installed={onboarding.steps.install}
          onNext={next}
        />,
      );
    case 3:
      return shell(
        "Conecta Redmine",
        "Con tu clave, las horas que confirmes llegan a Redmine.",
        <RedmineStep onNext={next} />,
      );
    case 4:
      return shell(month.title, month.lead, <MonthStep {...month} />);
  }
}

// ---- 1 · Antes de empezar

function IntroStep(props: { busy: boolean; onContinue: () => void }) {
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
        <Button variant="primary" disabled={props.busy} onClick={props.onContinue}>
          Entendido, continuar
        </Button>
      </Foot>
    </Section>
  );
}

// ---- 2 · Instala Forge

function InstallStep(props: {
  devices: readonly Device[];
  /** No se pudieron leer. */
  failed: boolean;
  onRetry: () => void;
  /** Lo dice el servidor: algún dispositivo ya envió su primera señal (D169). */
  installed: boolean;
  onNext: () => void;
}) {
  const connected = connectedDevices(props.devices);
  const tools = [
    ...new Set(
      connected
        .flatMap((d) => d.status?.collectors ?? [])
        .filter((c) => c.detected)
        .map(collectorName),
    ),
  ];
  return (
    <Section title="Comando de instalación">
      <InstallGuide />
      {props.failed ? (
        <div className="mt-4">
          <LoadFailed what="tus dispositivos" onRetry={props.onRetry} />
        </div>
      ) : connected.length > 0 ? (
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
        <Button variant="primary" disabled={!props.installed} onClick={props.onNext}>
          {props.installed ? "Continuar" : "Esperando a tu dispositivo…"}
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
      ) : key.query.error && key.query.data === undefined ? (
        <LoadFailed what="los datos de tu clave" onRetry={() => void key.query.refetch()} />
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

/** El mes que se recupera: mientras no acaba, se pregunta cada 3 s. */
function useMonth(enabled: boolean, done: boolean, devices: readonly Device[] | undefined) {
  const { api } = useApp();
  const today = madridDate(new Date());
  const from = isoDay({ ...today, day: 1 });
  const to = isoDay(today);
  const state = monthState(done, devices ?? []);
  const month = useQuery({
    queryKey: ["timesheets", from, to],
    queryFn: async () =>
      unwrap(await api.GET("/v1/me/timesheets", { params: { query: { from, to } } })).days,
    refetchInterval: state === "done" ? false : poll,
    enabled,
  });
  const { data: days, failed } = reading(month);
  const summary = days ? monthSummary(days) : null;
  const retry = () => void month.refetch();
  /** Sin leer los dispositivos no se sabe si alguno ya ha enviado su primera señal. */
  const unsure = state === "waiting" && devices === undefined;
  return { today, state, unsure, days, failed, retry, summary, ...monthTexts(state, summary) };
}

function MonthStep(props: ReturnType<typeof useMonth>) {
  const { today, state, days, summary } = props;
  return (
    <Section
      title={monthTitle(today)}
      aside={summary ? monthAside(state, summary.active) : undefined}
    >
      {props.failed ? (
        <LoadFailed what="los días del mes" onRetry={props.retry} />
      ) : !days ? (
        <Loading />
      ) : (
        <DayBars label="Horas de cada día" bars={monthStrip(today, days)} height={104} />
      )}
      <Foot
        note={
          state === "done" || props.unsure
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
            {summary?.firstDay ? (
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
  );
}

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
