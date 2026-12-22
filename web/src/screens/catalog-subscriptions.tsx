// Catálogo › Suscripciones (P2.1b, D81): unidad, precio y su origen; el precio por crédito se
// cambia como versión nueva desde una fecha.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useId, useState } from "react";
import { ApiError, unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { INSET, LoadFailed, Loading, Section } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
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
  const [editing, setEditing] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  return (
    <Section flush title="Suscripciones">
      {subscriptions.error ? (
        <div className={cn(INSET, "pb-3")}>
          <LoadFailed what="las suscripciones" onRetry={() => void subscriptions.refetch()} />
        </div>
      ) : !subscriptions.data ? (
        <div className={INSET}>
          <Loading />
        </div>
      ) : (
        <Table aria-label="Suscripciones">
          <thead>
            <tr>
              <TableHead>Suscripción</TableHead>
              <TableHead>Precio</TableHead>
              <TableHead wide>Origen</TableHead>
            </tr>
          </thead>
          <tbody>
            {subscriptions.data.map((s) => (
              <Fragment key={s.id}>
                <TableRow selected={saved === s.id}>
                  <TableCell>
                    {s.name}
                    <span className="type-caption block text-graphite">
                      en {unitLabel(s).toLowerCase()}
                    </span>
                  </TableCell>
                  <TableCell>
                    {subscriptionPrice(s)}
                    {s.unit === "credits" && editing !== s.id ? (
                      <Button
                        variant="link"
                        className="ml-3"
                        onClick={() => {
                          setEditing(s.id);
                          setSaved(null);
                        }}
                      >
                        Cambiar
                      </Button>
                    ) : null}
                    {s.unitPrices.slice(1).map((p) => (
                      <span key={p.validFrom} className="type-caption block text-graphite">
                        Antes, {formatUsd(p.unitPriceUsd)} desde el {formatIsoDay(p.validFrom)}
                      </span>
                    ))}
                  </TableCell>
                  <TableCell wide className="text-graphite">
                    {subscriptionOrigin(s)}
                  </TableCell>
                </TableRow>
                {editing === s.id ? (
                  <TableRow className="has-[button]:hover:bg-transparent">
                    <TableCell colSpan={3}>
                      <UnitPriceForm
                        subscription={s}
                        onDone={(ok) => {
                          setEditing(null);
                          if (ok) setSaved(s.id);
                        }}
                      />
                    </TableCell>
                  </TableRow>
                ) : null}
              </Fragment>
            ))}
          </tbody>
        </Table>
      )}
    </Section>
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
      className="flex flex-wrap items-start gap-3 py-1"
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
          className="num w-36"
        />
      </Field>
      <div className="flex gap-2 self-start pt-6">
        <Button type="submit" disabled={save.isPending}>
          Guardar precio
        </Button>
        <Button variant="ghost" onClick={() => props.onDone(false)}>
          Cancelar
        </Button>
      </div>
      <p
        className={cn(
          "type-caption basis-full",
          (touched && !parsed) || apiError ? "text-red-pencil" : "text-graphite",
        )}
      >
        {touched && !parsed
          ? "Escribe un precio mayor que 0, con hasta 6 decimales."
          : (apiError ??
            `${replaces ? `Sustituye los ${formatUsd(replaces.unitPriceUsd)} de ese día. ` : ""}Revalora los meses abiertos, no los cerrados.`)}
      </p>
    </form>
  );
}
