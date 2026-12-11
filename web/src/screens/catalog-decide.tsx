// Filas de decisión de Catálogo (DESIGN.md › Fila de decisión): qué es · la respuesta · el efecto al
// margen. Proyectos de Redmine sin cliente (D147, D148) y modelos que Forge no reconoce (P2.1b).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ApiError, unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { Button } from "../components/ui/button.tsx";
import { cn } from "../lib/utils.ts";
import {
  aliasAnswer,
  aliasNote,
  aliasOptions,
  type Candidate,
  type Client,
  candidateMeta,
  type ModelAlias,
  SEARCH,
  UNPRICED,
} from "./catalog-model.ts";
import { refreshCatalog, statusOf } from "./catalog-queries.ts";

/** Rejilla de tres columnas: qué es · la respuesta · el efecto al margen. */
export const ROW =
  "grid grid-cols-[minmax(220px,280px)_minmax(0,1fr)_minmax(180px,240px)] items-center gap-x-6 gap-y-2 border-b border-rule py-3.5 last:border-b-0 @max-[760px]:grid-cols-1";

/** Cabecera de grupo: una sola celda con regla en tinta; el subtotal o la nota, en grafito. */
export function GroupHead(props: { label: string; aside?: string; pending?: boolean }) {
  return (
    <h3 className="flex flex-wrap items-baseline gap-x-3 border-b border-ink py-2 text-sm leading-5 font-strong">
      <span className={props.pending ? "text-red-pencil" : undefined}>{props.label}</span>
      {props.aside ? <span className="font-normal text-graphite">{props.aside}</span> : null}
    </h3>
  );
}

const FIELD =
  "h-10 min-w-0 flex-1 rounded-md bg-paper px-3 shadow-[inset_0_0_0_1px_var(--rule)] @max-[760px]:w-full @max-[760px]:flex-[1_1_100%]";

/** Lo que pasó con un candidato en esta visita: la fila se queda en su sitio, en tinta. */
export type CandidateOutcome =
  | { readonly kind: "assigned"; readonly clientName: string }
  | { readonly kind: "dismissed" };

/**
 * Un proyecto de Redmine sin dar de alta: cliente y «Asignar», o «Descartar» (D147). Descartado,
 * «Recuperar». En «Por decidir» lleva el efecto al margen; en la lista de los demás, no.
 */
export function CandidateRow(props: {
  candidate: Candidate;
  clients: readonly Client[];
  outcome: CandidateOutcome | undefined;
  onOutcome: (outcome: CandidateOutcome | null) => void;
  withNote: boolean;
}) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const { candidate, outcome } = props;
  const id = useId();
  const [clientId, setClientId] = useState("");
  const path = { params: { path: { redmineProjectId: candidate.redmineProjectId } } };

  const assign = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.POST("/v1/projects", {
          body: { redmineProjectId: candidate.redmineProjectId, clientId },
        }),
      ),
    onSuccess: () => {
      const name = props.clients.find((c) => c.id === clientId)?.name ?? "";
      props.onOutcome({ kind: "assigned", clientName: name });
      void refreshCatalog(queryClient);
    },
  });
  const dismiss = useMutation({
    mutationFn: async (dismissed: boolean) =>
      unwrap(
        await api.PATCH("/v1/redmine/candidates/{redmineProjectId}", {
          ...path,
          body: { dismissed },
        }),
      ),
    onSuccess: (_, dismissed) => {
      // Recuperar desde la lista de los demás no deja huella: la fila vuelve a su estado normal.
      props.onOutcome(dismissed && props.withNote ? { kind: "dismissed" } : null);
      void refreshCatalog(queryClient);
    },
  });
  const busy = assign.isPending || dismiss.isPending;
  const error = assign.error ?? dismiss.error;

  const answer = (() => {
    if (outcome?.kind === "assigned") {
      return <span className="ink font-strong">{outcome.clientName}</span>;
    }
    if (outcome?.kind === "dismissed") {
      return (
        <>
          <span className="text-graphite">Descartado</span>
          <Button variant="link" disabled={busy} onClick={() => dismiss.mutate(false)}>
            Deshacer
          </Button>
        </>
      );
    }
    if (candidate.dismissed) {
      return (
        <Button variant="link" disabled={busy} onClick={() => dismiss.mutate(false)}>
          Recuperar
        </Button>
      );
    }
    return (
      <>
        <label htmlFor={`${id}-client`} className="sr-only">
          Cliente de {candidate.name}
        </label>
        <select
          id={`${id}-client`}
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          className={FIELD}
        >
          <option value="">Elige cliente…</option>
          {props.clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <Button disabled={!clientId || busy} onClick={() => assign.mutate()}>
          Asignar
        </Button>
        <Button variant="link" disabled={busy} onClick={() => dismiss.mutate(true)}>
          Descartar
        </Button>
      </>
    );
  })();

  const note =
    outcome?.kind === "assigned"
      ? "Ya se puede imputar en Horas."
      : outcome?.kind === "dismissed"
        ? "Sale de «Por decidir»."
        : props.withNote
          ? "Sus tareas aún no se pueden imputar."
          : "";

  return (
    <li className={cn(ROW, outcome && "rounded-sm bg-highlighter-soft transition-colors")}>
      <span className="min-w-0">
        <span className="block truncate font-strong">{candidate.name}</span>
        <span className="type-caption block text-graphite">{candidateMeta(candidate)}</span>
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        {answer}
        {error ? (
          <span role="alert" className="type-caption basis-full text-red-pencil">
            {candidateError(error)}
          </span>
        ) : null}
      </span>
      <span className="pencil type-caption">{note}</span>
    </li>
  );
}

const candidateError = (error: unknown): string => {
  switch (statusOf(error)) {
    case 404:
      return "Redmine ya no lo muestra. Sincroniza y vuelve a probar.";
    case 409:
      return "Ya estaba dado de alta. Míralo en Proyectos.";
    case 422:
      return "Ese cliente está archivado. Elige otro.";
    default:
      return "No se pudo guardar. Prueba otra vez.";
  }
};

/** Un modelo que Forge no reconoce: la sugerencia preseleccionada y a lápiz (P2.1b). */
export function ModelRow(props: { alias: ModelAlias; onDecided: (alias: ModelAlias) => void }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const { alias } = props;
  const id = useId();
  const [choice, setChoice] = useState(alias.suggestion?.id ?? "");
  const [query, setQuery] = useState("");
  const searching = choice === SEARCH;
  const search = useQuery({
    queryKey: ["models", query.trim()],
    queryFn: async () =>
      unwrap(await api.GET("/v1/models", { params: { query: { q: query.trim() } } })).items,
    enabled: searching && query.trim().length >= 2,
  });
  const picked = searching ? search.data?.find((m) => m.id === query.trim())?.id : choice;
  const decide = useMutation({
    mutationFn: async () => {
      const body =
        picked === UNPRICED
          ? { status: "unpriced" as const }
          : { status: "confirmed" as const, modelId: picked ?? "" };
      return unwrap(
        await api.PATCH("/v1/model-aliases/{id}", { params: { path: { id: alias.id } }, body }),
      );
    },
    onSuccess: (next) => {
      props.onDecided(next);
      void queryClient.invalidateQueries({ queryKey: ["me"] });
    },
  });
  const done = alias.status !== "pending";
  const isSuggestion = !!alias.suggestion && choice === alias.suggestion.id;

  return (
    <li className={cn(ROW, done && "rounded-sm bg-highlighter-soft transition-colors")}>
      <span className="min-w-0">
        <span className="mono block truncate font-strong">{alias.raw}</span>
        <span className="type-caption block text-graphite">
          {alias.toolKind ?? "cualquier herramienta"}
        </span>
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-3">
        {done ? (
          <span className="ink font-strong">{aliasAnswer(alias)}</span>
        ) : (
          <>
            <label htmlFor={`${id}-model`} className="sr-only">
              Modelo de {alias.raw}
            </label>
            {searching ? (
              <>
                <input
                  id={`${id}-model`}
                  list={`${id}-options`}
                  value={query}
                  placeholder="Busca por nombre o id del modelo"
                  onChange={(e) => setQuery(e.target.value)}
                  className={FIELD}
                />
                <datalist id={`${id}-options`}>
                  {(search.data ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </datalist>
              </>
            ) : (
              <select
                id={`${id}-model`}
                value={choice}
                onChange={(e) => setChoice(e.target.value)}
                className={cn(FIELD, isSuggestion && "pencil")}
              >
                {aliasOptions(alias).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            )}
            <Button disabled={!picked || decide.isPending} onClick={() => decide.mutate()}>
              Asignar
            </Button>
            {searching ? (
              <Button variant="link" onClick={() => setChoice(alias.suggestion?.id ?? "")}>
                Cancelar
              </Button>
            ) : null}
            {decide.error ? (
              <span role="alert" className="type-caption basis-full text-red-pencil">
                {decide.error instanceof ApiError && decide.error.status === 422
                  ? "La fuente de precios no publica ese modelo."
                  : "No se pudo guardar. Prueba otra vez."}
              </span>
            ) : null}
          </>
        )}
      </span>
      <span className="pencil type-caption">{aliasNote(alias)}</span>
    </li>
  );
}
