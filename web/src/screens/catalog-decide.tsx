// Filas de decisión de Catálogo (DESIGN.md › Fila de decisión): qué es y la respuesta. Proyectos de Redmine sin cliente (D147, D148) y modelos que Forge no reconoce (P2.1b).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useState } from "react";
import { ApiError, unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { List, ListRow } from "../components/list.tsx";
import { Button } from "../components/ui/button.tsx";
import { Input } from "../components/ui/input.tsx";
import { NativeSelect } from "../components/ui/native-select.tsx";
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

/** Las filas de decisión, iguales en Catálogo y en Cierre de mes: qué es y la respuesta. */
export function DecisionRows(props: { label: string; children: ReactNode }) {
  return (
    <List label={props.label} columns="minmax(0, 1fr) minmax(0, 1.2fr)">
      {props.children}
    </List>
  );
}

/** El desplegable de una fila de decisión: ocupa lo que dejan los botones. */
const PICK = "min-w-0 flex-[1_1_160px]";

/** Lo que pasó con un candidato en esta visita: la fila se queda en su sitio, subrayada. */
export type CandidateOutcome =
  | { readonly kind: "assigned"; readonly clientName: string }
  | { readonly kind: "dismissed" };

/**
 * Un proyecto de Redmine sin dar de alta: cliente y «Asignar», o «Descartar» (D147). Descartado,
 * «Recuperar».
 */
export function CandidateRow(props: {
  candidate: Candidate;
  clients: readonly Client[];
  outcome: CandidateOutcome | undefined;
  onOutcome: (outcome: CandidateOutcome | null) => void;
  /** En «Por decidir», lo descartado se queda en su sitio con «Deshacer». */
  keep: boolean;
}) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const { candidate, outcome } = props;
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
      props.onOutcome(dismissed && props.keep ? { kind: "dismissed" } : null);
      void refreshCatalog(queryClient);
    },
  });
  const busy = assign.isPending || dismiss.isPending;
  const error = assign.error ?? dismiss.error;

  const answer = (() => {
    if (outcome?.kind === "assigned") {
      return <span className="font-strong">{outcome.clientName}</span>;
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
        <NativeSelect
          aria-label={`Cliente de ${candidate.name}`}
          className={PICK}
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          options={[
            { value: "", label: "Elige cliente…" },
            ...props.clients.map((c) => ({ value: c.id, label: c.name })),
          ]}
        />
        <Button disabled={!clientId || busy} onClick={() => assign.mutate()}>
          Asignar
        </Button>
        <Button
          variant="ghost"
          className="px-3"
          disabled={busy}
          onClick={() => dismiss.mutate(true)}
        >
          Descartar
        </Button>
      </>
    );
  })();

  return (
    <ListRow selected={!!outcome} className="items-center">
      <span className="min-w-0">
        <span className="block break-words">{candidate.name}</span>
        <span className="type-caption block text-graphite">{candidateMeta(candidate)}</span>
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        {answer}
        {error ? (
          <span role="alert" className="type-caption basis-full text-red-pencil">
            {candidateError(error)}
          </span>
        ) : null}
      </span>
    </ListRow>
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

/** Un modelo que Forge no reconoce: la sugerencia, preseleccionada (P2.1b). */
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

  return (
    <ListRow selected={done} className="items-center">
      <span className="min-w-0">
        <span className="mono block break-all">{alias.raw}</span>
        <span className="type-caption block text-graphite">{aliasNote(alias)}</span>
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        {done ? (
          <span className="font-strong">{aliasAnswer(alias)}</span>
        ) : (
          <>
            {searching ? (
              <>
                <Input
                  aria-label={`Modelo de ${alias.raw}`}
                  list={`${id}-options`}
                  value={query}
                  placeholder="Busca por nombre o id"
                  onChange={(e) => setQuery(e.target.value)}
                  className={PICK}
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
              <NativeSelect
                aria-label={`Modelo de ${alias.raw}`}
                className={PICK}
                value={choice}
                onChange={(e) => setChoice(e.target.value)}
                options={aliasOptions(alias)}
              />
            )}
            <Button disabled={!picked || decide.isPending} onClick={() => decide.mutate()}>
              Asignar
            </Button>
            {searching ? (
              <Button
                variant="ghost"
                className="px-3"
                onClick={() => setChoice(alias.suggestion?.id ?? "")}
              >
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
    </ListRow>
  );
}
