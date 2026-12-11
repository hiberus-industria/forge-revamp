// Catálogo › Suscripciones (P2.1b, D81): unidad, precio y su origen; el precio por crédito se
// cambia como versión nueva desde una fecha.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ApiError, unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { LoadFailed } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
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

const CELL = "border-b border-rule py-3.5 pr-6 align-baseline last:pr-0";
/** Columnas secundarias: se esconden en móvil (DESIGN.md › Responsive). */
const SECONDARY = "@max-[760px]:hidden";

export function SubscriptionsSheet() {
  const { api } = useApp();
  const subscriptions = useQuery({
    queryKey: ["subscriptions"],
    queryFn: async () => unwrap(await api.GET("/v1/subscriptions")).items,
  });
  const [editing, setEditing] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  return (
    <section
      aria-label="Suscripciones"
      className="min-w-0 rounded-md rounded-tl-none bg-sheet px-7 py-6 @max-[760px]:px-4 @max-[760px]:py-5"
    >
      {subscriptions.error ? (
        <LoadFailed what="las suscripciones" onRetry={() => void subscriptions.refetch()} />
      ) : (
        <table className="w-full border-collapse text-left [&_tbody:last-child_tr:last-child>td]:border-b-0">
          <thead className="type-caption text-graphite">
            <tr>
              <th scope="col" className={cn(CELL, "py-2 font-normal")}>
                Suscripción
              </th>
              <th scope="col" className={cn(CELL, SECONDARY, "py-2 font-normal")}>
                Unidad
              </th>
              <th scope="col" className={cn(CELL, "py-2 font-normal")}>
                Precio
              </th>
              <th scope="col" className={cn(CELL, SECONDARY, "py-2 font-normal")}>
                Origen
              </th>
              <th scope="col" className={cn(CELL, "py-2")}>
                <span className="sr-only">Acciones</span>
              </th>
            </tr>
          </thead>
          {(subscriptions.data ?? []).map((s) => (
            <tbody key={s.id} className={cn(saved === s.id && "bg-highlighter-soft")}>
              <tr>
                <td className={cn(CELL, "font-strong")}>{s.name}</td>
                <td className={cn(CELL, SECONDARY)}>{unitLabel(s)}</td>
                <td className={CELL}>{subscriptionPrice(s)}</td>
                <td className={cn(CELL, SECONDARY, "type-caption text-graphite")}>
                  {subscriptionOrigin(s)}
                </td>
                <td className={cn(CELL, "text-right whitespace-nowrap")}>
                  {s.unit === "credits" && editing !== s.id ? (
                    <Button
                      variant="link"
                      onClick={() => {
                        setEditing(s.id);
                        setSaved(null);
                      }}
                    >
                      Cambiar precio
                    </Button>
                  ) : null}
                </td>
              </tr>
              {s.unitPrices.slice(1).map((p) => (
                <tr key={p.validFrom}>
                  <td
                    colSpan={5}
                    className="type-caption border-b border-dashed border-rule py-2 text-graphite"
                  >
                    Antes: {formatUsd(p.unitPriceUsd)} por crédito desde el{" "}
                    {formatIsoDay(p.validFrom)}.
                  </td>
                </tr>
              ))}
              {editing === s.id ? (
                <tr>
                  <td colSpan={5} className="border-b border-rule">
                    <UnitPriceForm
                      subscription={s}
                      onDone={(ok) => {
                        setEditing(null);
                        if (ok) setSaved(s.id);
                      }}
                    />
                  </td>
                </tr>
              ) : null}
            </tbody>
          ))}
        </table>
      )}
      <p className="pencil type-caption mt-4">
        Cambiar un precio revalora los meses abiertos, no los cerrados.
      </p>
    </section>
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
      className="flex flex-wrap items-end gap-x-4 gap-y-3 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        if (parsed) save.mutate();
      }}
    >
      <label className="flex flex-col gap-1" htmlFor={`${id}-from`}>
        <span className="type-caption text-graphite">Desde</span>
        <input
          id={`${id}-from`}
          type="date"
          required
          value={validFrom}
          onChange={(e) => setValidFrom(e.target.value)}
          className="h-10 rounded-md bg-paper px-3 shadow-[inset_0_0_0_1px_var(--rule)]"
        />
      </label>
      <label className="flex flex-col gap-1" htmlFor={`${id}-price`}>
        <span className="type-caption text-graphite">Dólares por crédito</span>
        <input
          id={`${id}-price`}
          inputMode="decimal"
          placeholder="0,01"
          value={price}
          aria-invalid={touched && !parsed}
          onChange={(e) => setPrice(e.target.value)}
          className="num h-10 w-32 rounded-md bg-paper px-3 shadow-[inset_0_0_0_1px_var(--rule)] aria-invalid:shadow-[inset_0_0_0_1px_var(--red-pencil)]"
        />
      </label>
      <Button type="submit" disabled={save.isPending}>
        Guardar precio
      </Button>
      <Button type="button" variant="link" onClick={() => props.onDone(false)}>
        Cancelar
      </Button>
      <p className="type-caption basis-full">
        {touched && !parsed ? (
          <span className="text-red-pencil">
            Escribe un precio mayor que 0, con hasta 6 decimales.
          </span>
        ) : apiError ? (
          <span className="text-red-pencil">{apiError}</span>
        ) : (
          <span className="pencil">
            {replaces
              ? `Sustituye los ${formatUsd(replaces.unitPriceUsd)} desde el ${formatIsoDay(validFrom)}.`
              : "Vale desde ese día hasta el siguiente cambio."}
          </span>
        )}
      </p>
    </form>
  );
}
