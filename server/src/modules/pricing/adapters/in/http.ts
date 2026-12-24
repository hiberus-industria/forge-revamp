import { Hono } from "hono";
import { z } from "zod";
import { parseJsonBody } from "../../../../shared/http/body.ts";
import { problem } from "../../../../shared/http/problem.ts";
import type { RequestVariables } from "../../../../shared/http/request-context.ts";
import { type Id, parseDay, parseId } from "../../../../shared/kernel/index.ts";
import type {
  AliasView,
  DecideAlias,
  ListAliases,
  SearchModels,
} from "../../application/models.ts";
import type {
  ListSubscriptions,
  SetUnitPrice,
  SubscriptionView,
} from "../../application/subscriptions.ts";
import type { ModelAliasId, ModelId } from "../../domain/model.ts";
import type { SubscriptionId } from "../../domain/subscription.ts";

/** Lo que estos adaptadores necesitan de la petición autenticada (lo pone `requirePerson`). */
type Env = { Variables: RequestVariables & { current: { person: { id: Id<"Person"> } } } };

const STATUS = ["auto", "confirmed", "pending", "unpriced"] as const;

const aliasView = ({ alias, model, suggestion, unvaluedUses }: AliasView) => ({
  id: alias.id,
  raw: alias.raw,
  toolKind: alias.toolKind,
  status: alias.status,
  model,
  suggestion,
  unvaluedUses,
});

const decision = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("confirmed"),
    modelId: z.string().trim().min(3).max(300).includes("/"),
  }),
  z.object({ status: z.literal("unpriced") }),
]);

/** `GET /v1/model-aliases`, `PATCH /v1/model-aliases/{id}` (manager, 09 § Modelos, D140). */
export const modelAliasRoutes = (deps: { list: ListAliases; decide: DecideAlias }): Hono<Env> =>
  new Hono<Env>()
    .get("/", async (c) => {
      const raw = c.req.query("status");
      const status = raw === undefined ? null : STATUS.find((s) => s === raw);
      if (status === undefined) {
        return problem(c, 400, "Estado no válido", `status: uno de ${STATUS.join(", ")}`);
      }
      return c.json({ items: (await deps.list(status)).map(aliasView) });
    })
    .patch("/:id", async (c) => {
      const id = parseId<"ModelAlias">(c.req.param("id"));
      if (!id) return problem(c, 404, "Alias no encontrado");
      const body = await parseJsonBody(c, decision);
      if (!body.ok) return problem(c, 400, "Cuerpo no válido", body.error.issues.join("; "));
      const result = await deps.decide(
        id as ModelAliasId,
        body.value.status === "confirmed"
          ? { status: "confirmed", modelId: body.value.modelId as ModelId }
          : { status: "unpriced" },
        c.var.current.person.id,
      );
      if (result.ok) return c.json(aliasView(result.value));
      return result.error.kind === "not_found"
        ? problem(c, 404, "Alias no encontrado")
        : problem(c, 422, "Modelo desconocido", "La fuente de precios no publica ese modelo.");
    });

/** `GET /v1/models?q=`: modelos de la fuente para elegir uno en Catálogo (manager). */
export const modelRoutes = (search: SearchModels): Hono<Env> =>
  new Hono<Env>().get("/", async (c) => {
    const q = (c.req.query("q") ?? "").slice(0, 100);
    return c.json({ items: await search(q) });
  });

const subscriptionView = ({ subscription, unitPrices, currentUnitPrice }: SubscriptionView) => ({
  id: subscription.id,
  code: subscription.code,
  name: subscription.name,
  unit: subscription.unit,
  paidByCompany: subscription.paidByCompany,
  fallbackPriceProvider: subscription.fallbackPriceProvider,
  currentUnitPriceUsd: currentUnitPrice?.unitPriceUsd ?? null,
  unitPrices: unitPrices.map((p) => ({ validFrom: p.validFrom, unitPriceUsd: p.unitPriceUsd })),
});

const unitPriceBody = z.object({
  validFrom: z.string().refine((v) => parseDay(v) !== null, "fecha AAAA-MM-DD"),
  unitPriceUsd: z.string().regex(/^\d{1,6}(?:\.\d{1,6})?$/, "decimal con punto, hasta 6 decimales"),
});

/** `GET /v1/subscriptions`, `POST /v1/subscriptions/{id}/unit-prices` (manager, D81). */
export const subscriptionRoutes = (deps: {
  list: ListSubscriptions;
  setUnitPrice: SetUnitPrice;
}): Hono<Env> =>
  new Hono<Env>()
    .get("/", async (c) => c.json({ items: (await deps.list()).map(subscriptionView) }))
    .post("/:id/unit-prices", async (c) => {
      const id = parseId<"Subscription">(c.req.param("id"));
      if (!id) return problem(c, 404, "Suscripción no encontrada");
      const body = await parseJsonBody(c, unitPriceBody);
      if (!body.ok) return problem(c, 400, "Cuerpo no válido", body.error.issues.join("; "));
      const validFrom = parseDay(body.value.validFrom);
      if (!validFrom) return problem(c, 400, "Cuerpo no válido", "validFrom: fecha AAAA-MM-DD");
      const result = await deps.setUnitPrice(
        id as SubscriptionId,
        { validFrom, unitPriceUsd: body.value.unitPriceUsd },
        c.var.current.person.id,
      );
      if (result.ok) return c.json(subscriptionView(result.value), 201);
      switch (result.error.kind) {
        case "not_found":
          return problem(c, 404, "Suscripción no encontrada");
        case "not_credits":
          return problem(
            c,
            422,
            "La suscripción no se mide en créditos",
            "Solo las suscripciones en créditos tienen precio por crédito (D81).",
          );
        case "invalid_price":
          return problem(c, 422, "Precio no válido", "El precio por crédito debe ser mayor que 0.");
        case "period_closed":
          return problem(
            c,
            409,
            "Mes cerrado",
            `${result.error.period} está cerrado: el precio no puede empezar en un mes cerrado.`,
          );
      }
    });
