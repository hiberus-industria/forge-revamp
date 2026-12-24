// Lo que espera una decisión del catálogo (visual-direction § Catálogo): proyectos de Redmine sin
// cliente (D147, D148) y modelos que Forge no reconoce (P2.1b). Se marca qué y se responde una vez,
// desde la barra de lo marcado; lo respondido en esta visita se queda en su sitio.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Cpu, EyeOff, FolderInput, Plus, Undo2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { ApiError, unwrap } from "../api/client.ts";
import { reading } from "../api/reading.ts";
import { useApp } from "../app-context.tsx";
import { Section } from "../components/page.tsx";
import { Picker, useDebounced } from "../components/picker.tsx";
import {
  SelectAll,
  SelectionBar,
  SelectList,
  SelectRow,
  useSelection,
} from "../components/selection.tsx";
import { Button } from "../components/ui/button.tsx";
import {
  Command,
  CommandFailed,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandStatus,
  matches,
} from "../components/ui/command.tsx";
import { toast } from "../components/ui/toast.tsx";
import { cn } from "../lib/utils.ts";
import { formatNumber } from "../locale.ts";
import {
  aliasAnswer,
  aliasNote,
  type Candidate,
  type Client,
  candidateMeta,
  type ModelAlias,
  UNPRICED_NOTE,
} from "./catalog-model.ts";
import { problemText, refreshCatalog, statusOf, useClients } from "./catalog-queries.ts";
import { ClientDialog } from "./client-dialog.tsx";
import { PERIODS } from "./period-queries.ts";
import { toolName } from "./timesheet-model.ts";

/** Qué es, con su dato debajo. */
function What(props: { name: string; under: string; mono?: boolean }) {
  return (
    <span className="min-w-0">
      <span className={cn("block truncate", props.mono && "mono")} title={props.name}>
        {props.name}
      </span>
      <span className="type-caption block truncate text-graphite" title={props.under}>
        {props.under}
      </span>
    </span>
  );
}

const uses = (n: number): string => (n === 1 ? "1 uso" : `${formatNumber(n)} usos`);

// ---- Modelos

/** Los modelos que Forge no reconoce, en Catálogo y en Cierre de mes. */
export function ModelList(props: {
  title: string;
  note?: ReactNode;
  rows: readonly ModelAlias[];
  onDecided: (alias: ModelAlias) => void;
}) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const open = props.rows.filter((a) => a.status === "pending");
  const selection = useSelection(open.map((a) => a.id));
  const picked = open.filter((a) => selection.keys.has(a.id));
  const decide = useMutation({
    mutationFn: async (modelId: string | null) => {
      const body =
        modelId === null
          ? { status: "unpriced" as const }
          : { status: "confirmed" as const, modelId };
      for (const alias of picked) {
        props.onDecided(
          unwrap(
            await api.PATCH("/v1/model-aliases/{id}", { params: { path: { id: alias.id } }, body }),
          ),
        );
      }
    },
    onSuccess: selection.clear,
    onError: (error) =>
      toast(
        error instanceof ApiError && error.status === 422
          ? "La fuente de precios no publica ese modelo."
          : "No se pudo guardar. Prueba otra vez.",
        true,
      ),
    // El menú y los meses que bloqueaban (Cierre de mes y «Impiden cerrar…»).
    onSettled: () =>
      Promise.all([["me"], PERIODS].map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });
  return (
    <Section
      flush
      title={props.title}
      lead={<SelectAll selection={selection} count={open.length} />}
      aside={open.length > 0 ? props.note : null}
    >
      <SelectionBar selection={selection}>
        <Picker
          label="Asignar a…"
          icon={<Cpu aria-hidden />}
          ariaLabel={`Asignar ${picked.map((a) => a.raw).join(", ")} a un modelo`}
          disabled={decide.isPending}
        >
          {(close) => (
            <Models
              suggestions={picked.flatMap((a) => (a.suggestion ? [a.suggestion] : []))}
              onPick={(id) => {
                close();
                decide.mutate(id);
              }}
            />
          )}
        </Picker>
      </SelectionBar>
      <SelectList
        label={props.title}
        columns="minmax(0, 1fr) minmax(0, max-content) max-content"
        mobile="minmax(0, 1fr) max-content"
      >
        {props.rows.map((a) => {
          const done = a.status !== "pending";
          return (
            <SelectRow
              key={a.id}
              id={a.id}
              name={`Marcar ${a.raw}`}
              selection={selection}
              done={done}
            >
              <What
                mono
                name={a.raw}
                under={
                  done
                    ? aliasNote(a)
                    : a.toolKind
                      ? toolName(a.toolKind)
                      : "En cualquier herramienta"
                }
              />
              <span className={cn("truncate @max-xl:hidden", done ? "font-strong" : "pencil")}>
                {done ? aliasAnswer(a) : a.suggestion ? `Parece ${a.suggestion.displayName}` : ""}
              </span>
              <span className="num text-graphite">
                {done ? (
                  <span className="font-strong text-ink @xl:hidden">{aliasAnswer(a)}</span>
                ) : (
                  uses(a.unvaluedUses)
                )}
              </span>
            </SelectRow>
          );
        })}
      </SelectList>
    </Section>
  );
}

function Models(props: {
  suggestions: readonly { readonly id: string; readonly displayName: string }[];
  onPick: (id: string | null) => void;
}) {
  const { api } = useApp();
  const [query, setQuery] = useState("");
  const q = useDebounced(query.trim(), 200);
  const search = useQuery({
    queryKey: ["models", q],
    queryFn: async () => unwrap(await api.GET("/v1/models", { params: { query: { q } } })).items,
    enabled: q.length >= 2,
  });
  const typing = query.trim().length >= 2;
  const waiting = typing && (query.trim() !== q || search.isPending);
  const found = typing && !waiting ? (search.data ?? []) : [];
  const alike = typing ? [] : [...new Map(props.suggestions.map((m) => [m.id, m])).values()];
  return (
    <Command label="Modelos" shouldFilter={false}>
      <CommandInput
        autoFocus
        placeholder="Busca un modelo"
        value={query}
        onValueChange={setQuery}
      />
      <CommandList label="Modelos">
        {waiting ? <CommandStatus>Buscando…</CommandStatus> : null}
        {typing && !waiting && found.length === 0 ? (
          <CommandStatus>
            {search.error ? "No se pudo buscar." : "Ningún modelo con ese nombre."}
          </CommandStatus>
        ) : null}
        {alike.length > 0 ? (
          <CommandGroup heading="Se parece a">
            {alike.map((m) => (
              <CommandItem key={m.id} value={m.id} onSelect={() => props.onPick(m.id)}>
                {m.displayName}
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
        {found.map((m) => (
          <CommandItem key={m.id} value={m.id} onSelect={() => props.onPick(m.id)}>
            {m.name}
            <span className="type-caption block text-graphite">{m.id}</span>
          </CommandItem>
        ))}
        {typing ? null : (
          <CommandGroup heading={alike.length > 0 ? "Si no es ninguno" : "Si no está publicado"}>
            <CommandItem value="unpriced" onSelect={() => props.onPick(null)}>
              Sin precio
              <span className="type-caption block text-graphite">{UNPRICED_NOTE}</span>
            </CommandItem>
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  );
}

// ---- Proyectos de Redmine

/** Lo que pasó con un candidato en esta visita: la fila se queda en su sitio. */
export type CandidateOutcome =
  | { readonly kind: "assigned"; readonly clientName: string }
  | { readonly kind: "dismissed" };

/**
 * Proyectos de Redmine sin dar de alta: se les da cliente (uno que ya está o uno nuevo) o se
 * descartan (D147). `idle`: los que no están por decidir; lo descartado se recupera.
 */
export function CandidateList(props: {
  title: string;
  rows: readonly Candidate[];
  outcomes: ReadonlyMap<number, CandidateOutcome>;
  onOutcome: (candidate: Candidate, outcome: CandidateOutcome | null) => void;
  idle?: boolean;
  /** Delante de la acción (el buscador de una lista larga). */
  tools?: ReactNode;
}) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const open = props.rows.filter((c) => !props.outcomes.has(c.redmineProjectId));
  const selection = useSelection(open.map((c) => String(c.redmineProjectId)));
  /** El nombre escrito al buscar un cliente que no está; nulo sin el diálogo. */
  const [creating, setCreating] = useState<string | null>(null);
  const picked = open.filter((c) => selection.keys.has(String(c.redmineProjectId)));
  const settled = {
    onSuccess: selection.clear,
    onError: (error: unknown) => toast(candidateError(error), true),
    onSettled: () => refreshCatalog(queryClient),
  };
  const assign = useMutation({
    mutationFn: async (client: Client) => {
      for (const c of picked) {
        unwrap(
          await api.POST("/v1/projects", {
            body: { redmineProjectId: c.redmineProjectId, clientId: client.id },
          }),
        );
        props.onOutcome(c, { kind: "assigned", clientName: client.name });
      }
    },
    ...settled,
  });
  const dismiss = useMutation({
    mutationFn: async (input: { rows: readonly Candidate[]; dismissed: boolean }) => {
      for (const c of input.rows) {
        unwrap(
          await api.PATCH("/v1/redmine/candidates/{redmineProjectId}", {
            params: { path: { redmineProjectId: c.redmineProjectId } },
            body: { dismissed: input.dismissed },
          }),
        );
        // Entre los que no están por decidir no deja huella: la fila cambia de estado y ya está.
        props.onOutcome(c, input.dismissed && !props.idle ? { kind: "dismissed" } : null);
      }
    },
    ...settled,
  });
  const busy = assign.isPending || dismiss.isPending;
  const back = picked.length > 0 && picked.every((c) => c.dismissed);
  return (
    <Section
      flush
      title={props.title}
      lead={<SelectAll selection={selection} count={open.length} />}
      aside={props.tools}
    >
      <SelectionBar selection={selection}>
        <Picker
          label="Asignar a…"
          icon={<FolderInput aria-hidden />}
          ariaLabel={`Asignar ${picked.map((c) => c.name).join(", ")} a un cliente`}
          disabled={busy}
        >
          {(close) => (
            <ClientOptions
              onPick={(client) => {
                close();
                assign.mutate(client);
              }}
              onNew={(name) => {
                close();
                setCreating(name);
              }}
            />
          )}
        </Picker>
        <Button
          variant="bar"
          className="px-3"
          disabled={busy}
          onClick={() => dismiss.mutate({ rows: picked, dismissed: !back })}
        >
          {back ? <Undo2 aria-hidden /> : <EyeOff aria-hidden />}
          <span className="max-md:sr-only">{back ? "Recuperar" : "Descartar"}</span>
        </Button>
      </SelectionBar>
      <ClientDialog
        open={creating !== null}
        onOpenChange={(open) => !open && setCreating(null)}
        name={creating ?? ""}
        consequence={
          picked.length === 1
            ? `Se le asigna ${picked[0]?.name}.`
            : `Se le asignan los ${picked.length} proyectos marcados.`
        }
        onSaved={(client) => assign.mutate(client)}
      />
      <SelectList
        label={props.title}
        columns="minmax(0, 1fr) max-content"
        mobile="minmax(0, 1fr) minmax(0, max-content)"
      >
        {props.rows.map((c) => {
          const outcome = props.outcomes.get(c.redmineProjectId);
          return (
            <SelectRow
              key={c.redmineProjectId}
              id={String(c.redmineProjectId)}
              name={`Marcar ${c.name}`}
              selection={selection}
              done={!!outcome}
            >
              <What name={c.name} under={candidateMeta(c)} />
              <span className="flex min-w-0 items-center gap-3">
                {outcome?.kind === "assigned" ? (
                  <span className="truncate font-strong">{outcome.clientName}</span>
                ) : outcome?.kind === "dismissed" ? (
                  <>
                    <span className="text-graphite">Descartado</span>
                    <Button
                      variant="link"
                      disabled={busy}
                      onClick={() => dismiss.mutate({ rows: [c], dismissed: false })}
                    >
                      Deshacer
                    </Button>
                  </>
                ) : null}
              </span>
            </SelectRow>
          );
        })}
      </SelectList>
    </Section>
  );
}

/** Los clientes sin archivar y, al final, dar de alta uno. */
export function ClientOptions(props: {
  current?: string;
  onPick: (client: Client) => void;
  /** Con lo escrito, por si era su nombre. */
  onNew: (name: string) => void;
}) {
  const [query, setQuery] = useState("");
  const clients = useClients();
  const { data, failed } = reading(clients);
  const name = query.trim();
  const shown = (data ?? []).filter(
    (c) => !c.archived && (name === "" || matches(c.name, name) === 1),
  );
  return (
    <Command label="Clientes" shouldFilter={false}>
      <CommandInput
        autoFocus
        placeholder="Busca un cliente"
        value={query}
        onValueChange={setQuery}
      />
      <CommandList label="Clientes">
        {failed ? (
          <CommandFailed what="los clientes" onRetry={() => void clients.refetch()} />
        ) : !data ? (
          <CommandStatus>Buscando…</CommandStatus>
        ) : shown.length === 0 ? (
          <CommandStatus>Ningún cliente con ese nombre.</CommandStatus>
        ) : null}
        {shown.map((c) => (
          <CommandItem
            key={c.id}
            value={c.id}
            checked={c.id === props.current}
            onSelect={() => props.onPick(c)}
          >
            {c.name}
          </CommandItem>
        ))}
        <CommandGroup className="mt-1.5 border-t border-rule pt-1.5">
          <CommandItem value="new" onSelect={() => props.onNew(shown.length === 0 ? name : "")}>
            <span className="flex items-center gap-2">
              <Plus aria-hidden className="size-4 text-graphite" />
              Nuevo cliente…
            </span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

const candidateError = (error: unknown): string => {
  switch (statusOf(error)) {
    case 404:
      return "Redmine ya no lo muestra. Sincroniza y vuelve a probar.";
    case 409:
      return problemText(error, "Ya estaba dado de alta. Míralo en Proyectos.");
    case 422:
      return "Ese cliente está archivado. Elige otro.";
    default:
      return "No se pudo guardar. Prueba otra vez.";
  }
};
