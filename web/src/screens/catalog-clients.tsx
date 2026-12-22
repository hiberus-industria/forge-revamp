// Catálogo › Clientes (D86, visual-direction § Catálogo): son de Forge, Redmine no interviene.
// Alta por nombre en la cabecera; en el menú de cada uno, «Renombrar», «Archivar» (solo sin proyectos) o «Recuperar».
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { INSET, LoadFailed, Section } from "../components/page.tsx";
import { RowMenu } from "../components/row-menu.tsx";
import { Button } from "../components/ui/button.tsx";
import { Dialog, DialogClose, DialogContent } from "../components/ui/dialog.tsx";
import { Field, Input } from "../components/ui/input.tsx";
import { Table, TableCell, TableHead, TableRow } from "../components/ui/table.tsx";
import { toast } from "../components/ui/toast.tsx";
import { cn } from "../lib/utils.ts";
import { type Client, sortClients } from "./catalog-model.ts";
import { problemText, refreshCatalog, statusOf, useClients } from "./catalog-queries.ts";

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
  const [renaming, setRenaming] = useState(false);
  const archive = useMutation({
    mutationFn: async (archived: boolean) =>
      unwrap(
        await api.PATCH("/v1/clients/{id}", {
          params: { path: { id: client.id } },
          body: { archived },
        }),
      ),
    onSuccess: () => refreshCatalog(queryClient),
    onError: (error) => toast(problemText(error, "No se pudo guardar. Prueba otra vez."), true),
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
      <TableCell>
        {client.name}
        {note ? <span className="type-caption text-graphite"> {note}</span> : null}
      </TableCell>
      <TableCell num wide>
        {client.projects}
      </TableCell>
      <TableCell className="w-px py-0 align-middle">
        <RowMenu
          of={client.name}
          actions={
            client.archived
              ? [{ label: "Recuperar", run: () => archive.mutate(false) }]
              : [
                  { label: "Renombrar…", run: () => setRenaming(true) },
                  ...(!client.internal && client.projects === 0
                    ? [{ label: "Archivar", run: () => archive.mutate(true) }]
                    : []),
                ]
          }
        />
        <Dialog open={renaming} onOpenChange={setRenaming}>
          <RenameDialog client={client} onDone={() => setRenaming(false)} />
        </Dialog>
      </TableCell>
    </TableRow>
  );
}

function RenameDialog(props: { client: Client; onDone: () => void }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const { client } = props;
  const id = useId();
  const [name, setName] = useState(client.name);
  const rename = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.PATCH("/v1/clients/{id}", {
          params: { path: { id: client.id } },
          body: { name },
        }),
      ),
    onSuccess: () => {
      props.onDone();
      void refreshCatalog(queryClient);
    },
  });
  return (
    <DialogContent
      title="Renombrar el cliente"
      footer={
        <>
          <DialogClose asChild>
            <Button variant="ghost">Cancelar</Button>
          </DialogClose>
          <Button
            variant="primary"
            type="submit"
            form={`${id}-form`}
            disabled={rename.isPending || name.trim() === "" || name.trim() === client.name}
          >
            Guardar
          </Button>
        </>
      }
    >
      <form
        id={`${id}-form`}
        onSubmit={(e) => {
          e.preventDefault();
          rename.mutate();
        }}
      >
        <Field label="Nombre" htmlFor={id} error={rename.error ? nameError(rename.error) : null}>
          <Input
            id={id}
            value={name}
            autoComplete="off"
            aria-invalid={!!rename.error}
            onChange={(e) => {
              setName(e.target.value);
              rename.reset();
            }}
          />
        </Field>
      </form>
    </DialogContent>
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
