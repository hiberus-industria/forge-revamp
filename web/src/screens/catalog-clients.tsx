// Catálogo › Clientes (D86, visual-direction § Catálogo): son de Forge, Redmine no interviene.
// Alta por nombre al pie, «Renombrar» en línea, «Archivar» solo sin proyectos y «Recuperar».
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { LoadFailed } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { cn } from "../lib/utils.ts";
import { type Client, sortClients } from "./catalog-model.ts";
import { problemText, refreshCatalog, statusOf, useClients } from "./catalog-queries.ts";

export const NEW_CLIENT_INPUT = "catalog-new-client";

/** Celdas de las tablas de Catálogo: regla bajo cada fila salvo la última (la hoja ya cierra). */
export const TD = "border-b border-rule py-3.5 pr-6 align-middle last:pr-0";
export const TH = "type-caption border-b border-rule py-2 pr-6 text-left font-normal text-graphite";
/** La última fila de la tabla no lleva regla. */
export const LAST_ROW = "[&>tr:last-child>td]:border-b-0";
const INPUT =
  "h-10 min-w-0 flex-1 rounded-md bg-paper px-3 shadow-[inset_0_0_0_1px_var(--rule)] aria-invalid:shadow-[inset_0_0_0_1px_var(--red-pencil)]";

const nameError = (error: unknown): string => {
  switch (statusOf(error)) {
    case 409:
      return "Ya hay un cliente con ese nombre.";
    case 400:
      return "Escribe un nombre de hasta 120 caracteres.";
    default:
      return "No se pudo guardar. Prueba otra vez.";
  }
};

export function ClientsSheet() {
  const clients = useClients();
  const [added, setAdded] = useState<string | null>(null);
  const rows = sortClients(clients.data ?? []);

  return (
    <section
      aria-label="Clientes"
      className="min-w-0 rounded-md rounded-tl-none bg-sheet px-7 py-6 @max-[760px]:px-4 @max-[760px]:py-5"
    >
      {clients.error ? (
        <LoadFailed what="los clientes" onRetry={() => void clients.refetch()} />
      ) : (
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th scope="col" className={TH}>
                Cliente
              </th>
              <th scope="col" className={cn(TH, "w-[120px] text-right @max-[760px]:hidden")}>
                Proyectos
              </th>
              <th scope="col" className={cn(TH, "pr-0")}>
                <span className="sr-only">Acciones</span>
              </th>
            </tr>
          </thead>
          <tbody className={LAST_ROW}>
            {rows.map((client) => (
              <ClientRow key={client.id} client={client} justAdded={client.id === added} />
            ))}
          </tbody>
        </table>
      )}
      <NewClientForm onAdded={setAdded} />
    </section>
  );
}

function ClientRow(props: { client: Client; justAdded: boolean }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const { client } = props;
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(client.name);
  const change = useMutation({
    mutationFn: async (body: { name?: string; archived?: boolean }) =>
      unwrap(await api.PATCH("/v1/clients/{id}", { params: { path: { id: client.id } }, body })),
    onSuccess: () => {
      setEditing(false);
      void refreshCatalog(queryClient);
    },
  });
  const note = client.internal
    ? "interno"
    : client.archived
      ? "archivado"
      : props.justAdded
        ? "recién añadido"
        : "";

  return (
    <tr
      className={cn(props.justAdded && "bg-highlighter-soft", client.archived && "text-graphite")}
    >
      <td className={TD} colSpan={editing ? 3 : 1}>
        {editing ? (
          <form
            className="flex w-full flex-wrap items-center gap-x-3 gap-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim() === client.name) return setEditing(false);
              change.mutate({ name });
            }}
          >
            <label htmlFor={`${id}-name`} className="sr-only">
              Nombre de {client.name}
            </label>
            <input
              id={`${id}-name`}
              value={name}
              autoComplete="off"
              // biome-ignore lint/a11y/noAutofocus: el campo aparece al pulsar «Renombrar».
              autoFocus
              aria-invalid={!!change.error}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setEditing(false);
              }}
              className={cn(INPUT, "max-w-[420px]")}
            />
            <Button type="submit" disabled={change.isPending}>
              Guardar
            </Button>
            <Button type="button" variant="link" onClick={() => setEditing(false)}>
              Cancelar
            </Button>
            {change.error ? (
              <span role="alert" className="type-caption basis-full text-red-pencil">
                {nameError(change.error)}
              </span>
            ) : null}
          </form>
        ) : (
          <>
            <span className={client.archived ? undefined : "font-strong"}>{client.name}</span>
            {note ? <span className="type-caption text-graphite"> {note}</span> : null}
            {change.error ? (
              <span role="alert" className="type-caption block text-red-pencil">
                {problemText(change.error, "No se pudo guardar. Prueba otra vez.")}
              </span>
            ) : null}
          </>
        )}
      </td>
      {editing ? null : (
        <>
          <td className={cn(TD, "num text-right @max-[760px]:hidden")}>{client.projects}</td>
          <td className={cn(TD, "text-right whitespace-nowrap")}>
            <span className="inline-flex gap-4">
              {client.archived ? (
                <Button variant="link" onClick={() => change.mutate({ archived: false })}>
                  Recuperar
                </Button>
              ) : (
                <>
                  <Button
                    variant="link"
                    onClick={() => {
                      change.reset();
                      setName(client.name);
                      setEditing(true);
                    }}
                  >
                    Renombrar
                  </Button>
                  {!client.internal && client.projects === 0 ? (
                    <Button variant="link" onClick={() => change.mutate({ archived: true })}>
                      Archivar
                    </Button>
                  ) : null}
                </>
              )}
            </span>
          </td>
        </>
      )}
    </tr>
  );
}

function NewClientForm(props: { onAdded: (id: string) => void }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [empty, setEmpty] = useState(false);
  const add = useMutation({
    mutationFn: async () => unwrap(await api.POST("/v1/clients", { body: { name } })),
    onSuccess: (client) => {
      setName("");
      props.onAdded(client.id);
      void refreshCatalog(queryClient);
    },
  });
  const message = empty
    ? "Escribe el nombre del cliente."
    : add.error
      ? nameError(add.error)
      : null;

  return (
    <form
      className="mt-2 flex flex-wrap items-end gap-x-4 gap-y-2 border-t border-ink pt-5"
      onSubmit={(e) => {
        e.preventDefault();
        setEmpty(name.trim() === "");
        if (name.trim() !== "") add.mutate();
      }}
    >
      <label htmlFor={NEW_CLIENT_INPUT} className="flex min-w-0 flex-[1_1_280px] flex-col gap-1">
        <span className="type-caption text-graphite">Cliente nuevo</span>
        <input
          id={NEW_CLIENT_INPUT}
          value={name}
          autoComplete="off"
          placeholder="Nombre del cliente"
          aria-invalid={!!message}
          onChange={(e) => {
            setName(e.target.value);
            setEmpty(false);
            add.reset();
          }}
          className={cn(INPUT, "w-full flex-none")}
        />
      </label>
      <Button
        type="submit"
        variant="primary"
        size="lg"
        disabled={add.isPending}
        className="flex-none"
      >
        Añadir cliente
      </Button>
      {message ? (
        <p role="alert" className="type-caption basis-full text-red-pencil">
          {message}
        </p>
      ) : null}
    </form>
  );
}
