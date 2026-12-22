// Catálogo › Clientes (D86, visual-direction § Catálogo): son de Forge, Redmine no interviene.
// Alta por nombre en la cabecera, «Renombrar» en línea, «Archivar» solo sin proyectos y «Recuperar».
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { INSET, LoadFailed, Section } from "../components/page.tsx";
import { RowMenu } from "../components/row-menu.tsx";
import { Button } from "../components/ui/button.tsx";
import { Input } from "../components/ui/input.tsx";
import { Table, TableCell, TableHead, TableRow } from "../components/ui/table.tsx";
import { cn } from "../lib/utils.ts";
import { type Client, sortClients } from "./catalog-model.ts";
import { problemText, refreshCatalog, statusOf, useClients } from "./catalog-queries.ts";

export const NEW_CLIENT_INPUT = "catalog-new-client";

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

export function ClientsSection() {
  const clients = useClients();
  const [added, setAdded] = useState<string | null>(null);
  const rows = sortClients(clients.data ?? []);
  return (
    <Section flush title="Clientes" aside={<NewClientForm onAdded={setAdded} />}>
      {clients.error ? (
        <div className={cn(INSET, "pb-3")}>
          <LoadFailed what="los clientes" onRetry={() => void clients.refetch()} />
        </div>
      ) : (
        <Table aria-label="Clientes">
          <thead>
            <tr>
              <TableHead>Cliente</TableHead>
              <TableHead num wide>
                Proyectos
              </TableHead>
              <TableHead>
                <span className="sr-only">Acciones</span>
              </TableHead>
            </tr>
          </thead>
          <tbody>
            {rows.map((client) => (
              <ClientRow key={client.id} client={client} justAdded={client.id === added} />
            ))}
          </tbody>
        </Table>
      )}
    </Section>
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
    <TableRow selected={props.justAdded} className={cn(client.archived && "text-graphite")}>
      <TableCell colSpan={editing ? 3 : 1}>
        {editing ? (
          <form
            className="flex w-full flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim() === client.name) return setEditing(false);
              change.mutate({ name });
            }}
          >
            <Input
              id={`${id}-name`}
              aria-label={`Nombre de ${client.name}`}
              value={name}
              autoComplete="off"
              autoFocus
              aria-invalid={!!change.error}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setEditing(false);
              }}
              className="max-w-[420px] flex-[1_1_200px]"
            />
            <Button type="submit" disabled={change.isPending}>
              Guardar
            </Button>
            <Button variant="ghost" onClick={() => setEditing(false)}>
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
            {client.name}
            {note ? <span className="type-caption text-graphite"> {note}</span> : null}
            {change.error ? (
              <span role="alert" className="type-caption block text-red-pencil">
                {problemText(change.error, "No se pudo guardar. Prueba otra vez.")}
              </span>
            ) : null}
          </>
        )}
      </TableCell>
      {editing ? null : (
        <>
          <TableCell num wide>
            {client.projects}
          </TableCell>
          <TableCell className="w-px py-0 align-middle">
            <RowMenu
              of={client.name}
              actions={
                client.archived
                  ? [{ label: "Recuperar", run: () => change.mutate({ archived: false }) }]
                  : [
                      {
                        label: "Renombrar",
                        run: () => {
                          change.reset();
                          setName(client.name);
                          setEditing(true);
                        },
                      },
                      ...(!client.internal && client.projects === 0
                        ? [{ label: "Archivar", run: () => change.mutate({ archived: true }) }]
                        : []),
                    ]
              }
            />
          </TableCell>
        </>
      )}
    </TableRow>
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
      className="flex flex-wrap items-center justify-end gap-2 @max-xl:w-full"
      onSubmit={(e) => {
        e.preventDefault();
        setEmpty(name.trim() === "");
        if (name.trim() !== "") add.mutate();
      }}
    >
      {message ? (
        <p role="alert" className="text-red-pencil">
          {message}
        </p>
      ) : null}
      <Input
        id={NEW_CLIENT_INPUT}
        aria-label="Cliente nuevo"
        value={name}
        autoComplete="off"
        placeholder="Cliente nuevo"
        aria-invalid={!!message}
        onChange={(e) => {
          setName(e.target.value);
          setEmpty(false);
          add.reset();
        }}
        className="w-52 @max-xl:flex-1"
      />
      <Button type="submit" disabled={add.isPending}>
        Añadir
      </Button>
    </form>
  );
}
