# F2 · Valoración

Resultado: cada consumo tiene unidades de plan, coste y precio catálogo en €, con precios y tipos de cambio fechados; asiento sin consumir calculado por persona-plan-mes (D61).

## P2.1 · Pricing: modelos, precios, FX y planes — M

**Objetivo:** fuentes de referencia fechadas y gestión de planes.
**Lee:** `AGENTS.md`, `06-valoracion.md` (§ datos de referencia, seed), `04-acl.md` (§ precios y tipos de cambio), `07-datos.md` (§ pricing).
**Entregables:**
- Módulo `pricing` (dominio + aplicación): `Model`, `ModelAlias` (resolución automática por coincidencia con models.dev, estado `pending` si ambigua), `PriceVersion`, `FxRate`, `PlanTemplate`, `PlanAssignment` (sin solapes). Alias con estado `no_catalog` (D58).
- ACL `integrations/modelsdev` y `integrations/ecb` (traductores puros + fixtures).
- Job `pricing.snapshot` diario (inserta solo cambios) + carga inicial.
- API: `/v1/model-aliases`, `/v1/plan-templates`, `/v1/plan-assignments` + seed de suscripciones/plantillas.
- SPA: `/settings/plans` (plantillas y asignaciones por persona con vigencias y overrides) y lista de alias pendientes.
**Aceptación:** tests: `priceAt` devuelve la versión vigente en una fecha pasada; alias `claude-sonnet-5-5-20261015` → `anthropic/claude-sonnet-5.5`; asignaciones solapadas → error de dominio.
**Fuera de alcance:** valoración de eventos.

## P2.2 · Valoración por consumo y asientos — M

**Objetivo:** implementar las fórmulas de `06-valoracion.md`.
**Lee:** `AGENTS.md`, `06-valoracion.md` (completo), `03-dominio.md` (§ invariantes 7 y 9), `07-datos.md` (§ valuation).
**Entregables:**
- Módulo `valuation`: `valueEvent` (puro) por `BillingModel`, exceso acumulado por persona-suscripción-mes, asiento sin consumir (`SeatCharge`) con prorrateo por días e imputación al proyecto interno "Licencias", conversión EUR, flags `calculated/estimated`.
- Jobs `valuation.value` (consumos nuevos y revaloración de periodos abiertos al confirmar alias o cambiar precio/plan), `valuation.overage` (persona-suscripción-mes, debounce) y `valuation.seats` (diario).
- Vista `v_event_costs` (aún sin splits: proyecto nulo).
- Inicio en SPA: tarjeta "Consumo de mis planes" (unidades vs incluido + previsión lineal fin de mes).
**Aceptación:** batería de tests de dominio con casos: Copilot con `credits` reportados, Copilot VS Code calculado, exceso por persona por encima de lo incluido, repartido por persona-mes e independiente del orden de llegada (D53, D54), exceso no permitido, fast mode (D57), Claude Ent, LiteLLM con coste 0 → precio tensorx, asiento de alta a mitad de mes, FX de fin de semana.
**Fuera de alcance:** cierre (F5).
