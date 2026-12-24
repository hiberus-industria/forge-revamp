import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { unwrap } from "../api/client.ts";
import { reading } from "../api/reading.ts";
import { useApp, useMe } from "../app-context.tsx";
import { InstallGuide } from "../components/install-guide.tsx";
import { Empty, LoadFailed, Loading, Section } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { toast } from "../components/ui/toast.tsx";
import { StepsShell } from "../layout/steps-shell.tsx";
import { problemText } from "./catalog-queries.ts";
import {
  connectedDevices,
  connectedText,
  firstPending,
  reachable,
  STEPS,
  type StepNumber,
} from "./onboarding-model.ts";
import { KEY_QUERY, RedmineKeyForm, useRedmineKey } from "./redmine-key.tsx";
import { Points } from "./settings.tsx";
import { type Device, toolLabel } from "./settings-model.ts";

/** Mientras se espera el primer heartbeat del CLI se pregunta cada 3 s. */
const POLL_MS = 3_000;

/** Sin nada leído y con fallo se deja de preguntar: lo dice la hoja, con «Reintentar» (D220). */
const poll = (query: { state: { data: unknown; error: Error | null } }): number | false =>
  query.state.data === undefined && query.state.error ? false : POLL_MS;

const DEVICES_QUERY = ["me", "devices"] as const;

/**
 * Primeros pasos (`/onboarding`, visual-direction § Primeros pasos, D169, D221): ruta y
 * marco propios, sin el menú de la app. La SPA refleja lo que hace el CLI: cada paso se completa desde
 * donde se haga y la página avanza sola con el primer heartbeat y la clave.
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
  const waiting = step === 2;
  const me = useMe(waiting ? POLL_MS : undefined);
  const onboarding = me.data?.onboarding;
  const devices = useQuery({
    queryKey: DEVICES_QUERY,
    queryFn: async () => unwrap(await api.GET("/v1/me/devices")).items,
    refetchInterval: waiting ? poll : false,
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
        // El último tiene su propia salida: «Lo haré más tarde».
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
        <RedmineStep />,
      );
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
            "Qué herramientas de IA tienes, su versión y si su uso llega a Forge",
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
        .flatMap((d) => d.status?.tools ?? [])
        .filter((t) => t.detected)
        .map(toolLabel),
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

function RedmineStep() {
  const navigate = useNavigate();
  const home = () => void navigate({ to: "/" });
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
          <Button variant="ghost" onClick={home}>
            Lo haré más tarde
          </Button>
        )}
        <Button variant="primary" disabled={!done} onClick={home}>
          Ir a Tu trabajo
        </Button>
      </Foot>
    </Section>
  );
}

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
