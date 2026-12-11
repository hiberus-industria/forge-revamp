import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ApiError, unwrap } from "../api/client.ts";
import { useApp } from "../app-context.tsx";
import { EmptyState, PageHeader, Sheet, Sheets } from "../components/page.tsx";
import { Button } from "../components/ui/button.tsx";
import { cn } from "../lib/utils.ts";
import { madridDate, monthName } from "../locale.ts";
import {
  aliasAnswer,
  aliasNote,
  aliasOptions,
  catalogHeadline,
  formatDayWithWeekday,
  formatIsoDay,
  formatUsd,
  type ModelAlias,
  parseUnitPrice,
  SEARCH,
  type Subscription,
  subscriptionOrigin,
  subscriptionPrice,
  UNPRICED,
  unitLabel,
} from "./catalog-model.ts";

/**
 * Catálogo (09 § Pantallas, visual-direction § Catálogo). P2.1b trae los modelos que Forge no
 * reconoce y la pestaña Suscripciones; los proyectos de Redmine sin cliente y las pestañas Clientes
 * y Proyectos llegan con P2.3a.
 */
export function CatalogScreen() {
  const { api } = useApp();
  const today = madridDate(new Date());
  const month = monthName(today.month);
  const pending = useQuery({
    queryKey: ["model-aliases", "pending"],
    queryFn: async () =>
      unwrap(await api.GET("/v1/model-aliases", { params: { query: { status: "pending" } } }))
        .items,
  });
  // Lo decidido en esta visita se queda en su sitio, en tinta (no desaparece al refrescar).
  const [decided, setDecided] = useState<ReadonlyMap<string, ModelAlias>>(new Map());
  const rows = mergeDecided(pending.data ?? [], decided);
  const open = rows.filter((a) => a.status === "pending").length;
  const headline = catalogHeadline(pending.data ? open : 0, month);

  return (
    <>
      <PageHeader
        context={`Catálogo, ${formatDayWithWeekday(today)}`}
        title={headline.title}
        lead={headline.lead}
      />
      <Sheets>
        {pending.error ? (
          <Sheet title="Por decidir">
            <LoadFailed what="los modelos por decidir" onRetry={() => void pending.refetch()} />
          </Sheet>
        ) : rows.length > 0 ? (
          <Sheet title="Por decidir">
            <h3 className="flex flex-wrap items-baseline gap-x-3 border-b border-ink py-2 text-sm leading-5 font-strong">
              <span className={open > 0 ? "text-red-pencil" : undefined}>
                Modelos que Forge no reconoce
              </span>
              <span className="font-normal text-graphite">
                {open > 0 ? `Impiden cerrar ${month}.` : "hecho"}
              </span>
            </h3>
            <ul aria-label="Modelos que Forge no reconoce">
              {rows.map((alias) => (
                <DecisionRow
                  key={alias.id}
                  alias={alias}
                  onDecided={(next) => setDecided((m) => new Map(m).set(next.id, next))}
                />
              ))}
            </ul>
          </Sheet>
        ) : null}
        <section aria-labelledby="catalog-title" className="mt-6">
          <h2 id="catalog-title" className="type-figure mb-4">
            El catálogo
          </h2>
          <div role="tablist" aria-label="Secciones del catálogo" className="flex">
            <button
              type="button"
              role="tab"
              aria-selected="true"
              className="h-11 rounded-t-md bg-sheet px-5 font-strong shadow-[inset_0_3px_0_var(--highlighter)]"
            >
              Suscripciones
            </button>
          </div>
          <SubscriptionsSheet />
        </section>
      </Sheets>
    </>
  );
}

const mergeDecided = (
  pending: readonly ModelAlias[],
  decided: ReadonlyMap<string, ModelAlias>,
): ModelAlias[] => {
  const byId = new Map(pending.map((a) => [a.id, a]));
  for (const [id, alias] of decided) byId.set(id, alias);
  return [...byId.values()].sort((a, b) => a.raw.localeCompare(b.raw, "es"));
};

function LoadFailed(props: { what: string; onRetry: () => void }) {
  return (
    <EmptyState
      message={`No se pudieron cargar ${props.what}.`}
      why="Puede ser un corte momentáneo de la conexión con Forge."
      action={<Button onClick={props.onRetry}>Reintentar</Button>}
    />
  );
}

/** Rejilla de tres columnas: qué es · la respuesta · el efecto al margen (DESIGN.md › Fila de decisión). */
const ROW =
  "grid grid-cols-[minmax(220px,280px)_minmax(0,1fr)_minmax(180px,240px)] items-center gap-x-6 gap-y-2 border-b border-rule py-3.5 last:border-b-0 @max-[760px]:grid-cols-1";

function DecisionRow(props: { alias: ModelAlias; onDecided: (alias: ModelAlias) => void }) {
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
  const isSuggestion = !!alias.suggestion && choice === alias.suggestion.id;

  return (
    <li className={cn(ROW, done && "rounded-sm bg-highlighter-soft transition-colors")}>
      <span className="min-w-0">
        <span className="mono block truncate font-strong">{alias.raw}</span>
        <span className="type-caption block text-graphite">
          {alias.toolKind ?? "cualquier herramienta"}
        </span>
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-3">
        {done ? (
          <span className="ink font-strong">{aliasAnswer(alias)}</span>
        ) : (
          <>
            <label htmlFor={`${id}-model`} className="sr-only">
              Modelo de {alias.raw}
            </label>
            {searching ? (
              <>
                <input
                  id={`${id}-model`}
                  list={`${id}-options`}
                  value={query}
                  placeholder="Busca por nombre o id del modelo"
                  onChange={(e) => setQuery(e.target.value)}
                  className="h-10 min-w-0 flex-1 rounded-md bg-paper px-3 shadow-[inset_0_0_0_1px_var(--rule)]"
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
              <select
                id={`${id}-model`}
                value={choice}
                onChange={(e) => setChoice(e.target.value)}
                className={cn(
                  "h-10 min-w-0 flex-1 rounded-md bg-paper px-3 shadow-[inset_0_0_0_1px_var(--rule)] @max-[760px]:w-full",
                  isSuggestion && "pencil",
                )}
              >
                {aliasOptions(alias).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            )}
            <Button disabled={!picked || decide.isPending} onClick={() => decide.mutate()}>
              Asignar
            </Button>
            {searching ? (
              <Button variant="link" onClick={() => setChoice(alias.suggestion?.id ?? "")}>
                Cancelar
              </Button>
            ) : null}
            {decide.error ? (
              <span className="type-caption basis-full text-red-pencil">
                {decide.error instanceof ApiError && decide.error.status === 422
                  ? "La fuente de precios no publica ese modelo."
                  : "No se pudo guardar. Prueba otra vez."}
              </span>
            ) : null}
          </>
        )}
      </span>
      <span className="pencil type-caption">{aliasNote(alias)}</span>
    </li>
  );
}

const CELL = "border-b border-rule py-3.5 pr-6 align-baseline last:pr-0";
/** Columnas secundarias: se esconden en móvil (DESIGN.md › Responsive). */
const SECONDARY = "@max-[760px]:hidden";

function SubscriptionsSheet() {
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
