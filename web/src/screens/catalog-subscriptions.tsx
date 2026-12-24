// Catálogo › Suscripciones (P2.1b, D81): unidad, precio y su origen; el precio por crédito se
// cambia, desde su menú, como versión nueva desde una fecha.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ApiError, unwrap } from "../api/client.ts";
import { reading } from "../api/reading.ts";
import { useApp } from "../app-context.tsx";
import { INSET, LoadFailed, Loading, Section } from "../components/page.tsx";
import { RowMenu } from "../components/row-menu.tsx";
import { Button } from "../components/ui/button.tsx";
import { Dialog, DialogContent } from "../components/ui/dialog.tsx";
import { Field, Input } from "../components/ui/input.tsx";
import { Table, TableCell, TableHead, TableRow } from "../components/ui/table.tsx";
import { cn } from "../lib/utils.ts";
import { madridDate } from "../locale.ts";
import {
  formatIsoDay,
  formatUsd,
  parseUnitPrice,
  type Subscription,
  subscriptionOrigin,
  subscriptionPrice,
  unitLabel,
} from "./catalog-model.ts";

export function SubscriptionsSection() {
  const { api } = useApp();
  const subscriptions = useQuery({
    queryKey: ["subscriptions"],
    queryFn: async () => unwrap(await api.GET("/v1/subscriptions")).items,
  });
  const { data, failed } = reading(subscriptions);
  const [saved, setSaved] = useState<string | null>(null);

  return (
    <Section flush title="Suscripciones">
      {failed ? (
        <div className={cn(INSET, "pb-5")}>
          <LoadFailed what="las suscripciones" onRetry={() => void subscriptions.refetch()} />
        </div>
      ) : !data ? (
        <div className={cn(INSET, "pb-5")}>
          <Loading />
        </div>
      ) : (
        <Table aria-label="Suscripciones">
          <thead>
            <tr>
              <TableHead>Suscripción</TableHead>
              <TableHead wide>Unidad</TableHead>
              <TableHead>Precio</TableHead>
              <TableHead wide>Origen</TableHead>
              <TableHead>
                <span className="sr-only">Acciones</span>
              </TableHead>
            </tr>
          </thead>
          <tbody>
            {data.map((s) => (
              <SubscriptionRow
                key={s.id}
                subscription={s}
                saved={saved === s.id}
                onSaved={() => setSaved(s.id)}
              />
            ))}
          </tbody>
        </Table>
      )}
    </Section>
  );
}

function SubscriptionRow(props: {
  subscription: Subscription;
  saved: boolean;
  onSaved: () => void;
}) {
  const { subscription: s } = props;
  const [editing, setEditing] = useState(false);
  return (
    <TableRow selected={props.saved}>
      <TableCell>{s.name}</TableCell>
      <TableCell wide>{unitLabel(s)}</TableCell>
      <TableCell>{subscriptionPrice(s)}</TableCell>
      <TableCell wide>{subscriptionOrigin(s)}</TableCell>
      <TableCell className="w-px py-0 align-middle">
        {s.unit === "credits" ? (
          <>
            <RowMenu
              of={s.name}
              actions={[{ label: "Cambiar el precio…", run: () => setEditing(true) }]}
            />
            <Dialog open={editing} onOpenChange={setEditing}>
              {editing ? (
                <DialogContent
                  title={`Precio de ${s.name}`}
                  description={s.unitPrices
                    .map(
                      (p) => `${formatUsd(p.unitPriceUsd)} desde el ${formatIsoDay(p.validFrom)}`,
                    )
                    .join("; ")}
                >
                  <UnitPriceForm
                    subscription={s}
                    onDone={(ok) => {
                      setEditing(false);
                      if (ok) props.onSaved();
                    }}
                  />
                </DialogContent>
              ) : null}
            </Dialog>
          </>
        ) : null}
      </TableCell>
    </TableRow>
  );
}

/** Precio por crédito desde una fecha (D81): una versión nueva; la misma fecha sustituye el valor. */
function UnitPriceForm(props: { subscription: Subscription; onDone: (saved: boolean) => void }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const id = useId();
  const today = madridDate(new Date());
  const firstOfMonth = `${today.year}-${String(today.month).padStart(2, "0")}-01`;
  const [validFrom, setValidFrom] = useState(firstOfMonth);
  const [price, setPrice] = useState("");
  const [touched, setTouched] = useState(false);
  const parsed = parseUnitPrice(price);
  const save = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.POST("/v1/subscriptions/{id}/unit-prices", {
          params: { path: { id: props.subscription.id } },
          body: { validFrom, unitPriceUsd: parsed ?? "" },
        }),
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["subscriptions"] });
      props.onDone(true);
    },
  });
  const replaces = props.subscription.unitPrices.find((p) => p.validFrom === validFrom);
  const apiError =
    save.error instanceof ApiError ? (save.error.problem?.detail ?? save.error.message) : null;

  return (
    <form
      className="grid grid-cols-2 gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        if (parsed) save.mutate();
      }}
    >
      <Field label="Desde" htmlFor={`${id}-from`}>
        <Input
          id={`${id}-from`}
          type="date"
          required
          value={validFrom}
          onChange={(e) => setValidFrom(e.target.value)}
        />
      </Field>
      <Field label="Dólares por crédito" htmlFor={`${id}-price`}>
        <Input
          id={`${id}-price`}
          inputMode="decimal"
          placeholder="0,01"
          value={price}
          aria-invalid={touched && !parsed}
          onChange={(e) => setPrice(e.target.value)}
          className="num"
        />
      </Field>
      <p
        className={cn(
          "type-caption col-span-full",
          (touched && !parsed) || apiError ? "text-red-pencil" : "text-graphite",
        )}
      >
        {touched && !parsed
          ? "Escribe un precio mayor que 0, con hasta 6 decimales."
          : (apiError ??
            `${replaces ? `Sustituye los ${formatUsd(replaces.unitPriceUsd)} de ese día. ` : ""}Revalora los meses abiertos, no los cerrados.`)}
      </p>
      <div className="col-span-full flex justify-end gap-2">
        <Button variant="ghost" onClick={() => props.onDone(false)}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>
          Guardar precio
        </Button>
      </div>
    </form>
  );
}
