import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { Button } from "../components/ui/button.tsx";
import { Dialog, DialogClose, DialogContent } from "../components/ui/dialog.tsx";
import { Field, Input } from "../components/ui/input.tsx";
import type { Client } from "./catalog-model.ts";
import { refreshCatalog, statusOf } from "./catalog-queries.ts";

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

/** Dar de alta un cliente o cambiarle el nombre (D86): el mismo diálogo desde cualquier sitio. */
export function ClientDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** El que se renombra; sin él, uno nuevo. */
  client?: Client;
  /** Lo que ya se había escrito al buscarlo. */
  name?: string;
  /** Qué pasa al crearlo («Se le asignan 2 proyectos.»). */
  consequence?: string | undefined;
  onSaved: (client: Client) => void;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {/* El formulario nace con cada apertura: no arrastra lo escrito la vez anterior. */}
      {props.open ? <ClientForm {...props} /> : null}
    </Dialog>
  );
}

function ClientForm(props: Parameters<typeof ClientDialog>[0]) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const id = useId();
  const { client } = props;
  const [value, setValue] = useState(client?.name ?? props.name ?? "");
  const save = useMutation({
    mutationFn: async () =>
      unwrap(
        client
          ? await api.PATCH("/v1/clients/{id}", {
              params: { path: { id: client.id } },
              body: { name: value.trim() },
            })
          : await api.POST("/v1/clients", { body: { name: value.trim() } }),
      ),
    onSuccess: (saved) => {
      void refreshCatalog(queryClient);
      props.onOpenChange(false);
      props.onSaved(saved);
    },
  });
  const ready = value.trim() !== "" && value.trim() !== client?.name && !save.isPending;
  return (
    <DialogContent
      title={client ? "Renombrar el cliente" : "Nuevo cliente"}
      description={
        client ? undefined : (props.consequence ?? "Después le asignas sus proyectos de Redmine.")
      }
      footer={
        <>
          <DialogClose asChild>
            <Button variant="ghost">Cancelar</Button>
          </DialogClose>
          <Button variant="primary" type="submit" form={`${id}-form`} disabled={!ready}>
            {client ? "Guardar" : "Crear cliente"}
          </Button>
        </>
      }
    >
      <form
        id={`${id}-form`}
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) save.mutate();
        }}
      >
        <Field label="Nombre" htmlFor={id} error={save.error ? nameError(save.error) : null}>
          <Input
            id={id}
            value={value}
            maxLength={120}
            autoComplete="off"
            placeholder="Como quieres que salga en el informe"
            aria-invalid={!!save.error}
            onChange={(e) => {
              setValue(e.target.value);
              save.reset();
            }}
          />
        </Field>
      </form>
    </DialogContent>
  );
}
