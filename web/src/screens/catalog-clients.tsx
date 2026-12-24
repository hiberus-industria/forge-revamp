// Catálogo › Clientes (D86, visual-direction § Catálogo): son de Forge, Redmine no interviene.
// Alta en un diálogo; en el menú de cada uno, «Renombrar», «Archivar» (solo sin proyectos) o «Recuperar».
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { unwrap } from "../api/client.ts";
import { reading } from "../api/reading.ts";
import { useApp } from "../app-context.tsx";
import { INSET, LoadFailed, Section } from "../components/page.tsx";
import { RowMenu } from "../components/row-menu.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Table, TableCell, TableHead, TableRow } from "../components/ui/table.tsx";
import { toast } from "../components/ui/toast.tsx";
import { cn } from "../lib/utils.ts";
import { type Client, sortClients } from "./catalog-model.ts";
import { problemText, refreshCatalog, useClients } from "./catalog-queries.ts";
import { ClientDialog } from "./client-dialog.tsx";

export function ClientsSection() {
  const clients = useClients();
  const [added, setAdded] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { data, failed } = reading(clients);
  const rows = sortClients(data ?? []);
  return (
    <Section
      flush
      title="Clientes"
      aside={
        <Button onClick={() => setCreating(true)}>
          <Plus aria-hidden />
          Nuevo cliente
        </Button>
      }
    >
      <ClientDialog
        open={creating}
        onOpenChange={setCreating}
        onSaved={(client) => setAdded(client.id)}
      />
      {failed ? (
        <div className={cn(INSET, "pb-5")}>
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
        {note ? <Badge>{note}</Badge> : null}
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
        <ClientDialog
          open={renaming}
          onOpenChange={setRenaming}
          client={client}
          onSaved={(saved) => toast(`Ahora se llama ${saved.name}.`)}
        />
      </TableCell>
    </TableRow>
  );
}
