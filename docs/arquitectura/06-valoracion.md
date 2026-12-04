# 06 · Valoración

Cada consumo se valora de tres formas (D3) y se guarda en **unidades brutas**; el dinero se calcula aparte con tablas **fechadas** (D15). Revalorar = volver a ejecutar, nunca editar eventos.

## Las tres cifras

| Cifra | Pregunta que responde | Moneda |
|---|---|---|
| **Unidades de plan** | ¿Cuánto he gastado de mi plan? | créditos (Copilot, Kiro) o USD medidos (Claude Ent, LiteLLM) |
| **Valor en plan** | ¿Cuánto vale ese consumo según el plan? | EUR |
| **Coste real** | ¿Cuánto le cuesta a Hiberus? = coste variable + parte de asiento | EUR |
| **Catálogo** | ¿Cuánto costaría por API directa del proveedor del modelo? | EUR |

## Datos de referencia (módulo `pricing`)

| Tabla | Fuente | Frecuencia |
|---|---|---|
| `price_versions(provider, model, components, valid_from)` | models.dev (job `pricing.snapshot`) | diaria; solo inserta si cambia |
| `fx_rates(date, usd_eur)` | BCE | diaria |
| `models(id, vendor, catalog_provider)` + `model_aliases(raw, tool?, model_id, status)` | models.dev + confirmación manual | al aparecer alias nuevo |
| `subscriptions(id, name, billing_model, unit, catalog_override?)` | seed + SPA | rara vez |
| `plan_templates(subscription, seat_price_usd, included_units, overage_unit_price_usd, overage_allowed, nominal_unit_value_usd, pool_scope, valid_from)` | SPA (manager) | rara vez |
| `plan_assignments(person, template, valid_from, valid_to, overrides)` | SPA (manager), explícitas (D26) | altas/bajas |

`catalog_provider` del modelo: el proveedor "de primera mano" para precio catálogo. Modelos Anthropic → `anthropic`; OpenAI → `openai`; modelos de pesos abiertos servidos por LiteLLM → `tensorx` (D29, models.dev lo incluye).

### Seed inicial de suscripciones (vigencia 2026-06-01, editable)

| Subscription | BillingModel | Asiento | Incluido | Exceso | Valor nominal unidad |
|---|---|---|---|---|---|
| Copilot Enterprise | `credit_pool` | 39 $ | 3.900 créditos | 0,01 $/crédito | 0,01 $ |
| Kiro Pro+ (fase posterior) | `credit_pool` | 40 $ | 2.000 créditos | 0,04 $/crédito | 0,02 $ (40/2.000) |
| Claude Enterprise | `seat_plus_metered` | 20 $ | — | tarifa API | — |
| LiteLLM → TensorX | `metered` | — | — | tarifa TensorX | — |

## Valoración por consumo

```
tokensCost(model, provider, date) = Σ tokens_k × price_k / 1e6     (k ∈ input, output, cacheRead, cacheWrite5m, cacheWrite1h, reasoning)
```
Reglas de precio: `cacheWrite1h` usa su componente si existe, si no `2 × input`; `cacheWrite5m` → `cache_write` o `1.25 × input`; `reasoning` sin precio propio → `output`; aplicar `context_over_200k`/`tiers` si el prompt los supera.

| BillingModel | Unidades de plan | Valor en plan (USD) | Coste variable (USD) |
|---|---|---|---|
| `credit_pool` (Copilot) | `reported.nanoUnits / 1e9` = créditos (exacto, verificado; 1 crédito = 0,01 $) · si no hay: `tokensCost(model, "github-copilot" o catalog_provider) × 100` (marcar `calculated`) | `créditos × nominal_unit_value` | parte de exceso (ver abajo) × `overage_unit_price` |
| `credit_pool` (Kiro) | `reported.credits` | `créditos × nominal_unit_value` | parte de exceso × precio exceso |
| `seat_plus_metered` (Claude Ent) | `tokensCost(model, catalog_provider)` en USD (o `reported.costUsd` si existe y > 0) | = unidades | = unidades |
| `metered` (LiteLLM) | `reported.costUsd` si > 0; si no `tokensCost(model, "tensorx")` (D29) | = unidades | = unidades |

**Catálogo** (todas): `tokensCost(model, catalog_provider, date)`. Si la fuente no da tokens (Kiro) → catálogo **estimado** a partir de créditos (fase posterior) y marcado `estimated`.

### Exceso en `credit_pool`

- Contador acumulado por `(persona, suscripción, mes)` en orden de `occurredAt`.
- Incluido de la persona = `included_units` de la plantilla o `overrides.included_units` de su asignación.
- Consumo que cruza el umbral: se divide en parte incluida y parte de exceso.
- Si `overage_allowed = false` y se supera, coste variable = 0 y el consumo se marca `over_limit` (informativo).
- `pool_scope = person` (por defecto). Copilot reparte el pool a nivel de organización: es una **aproximación documentada**; si se configura `pool_scope = org`, el umbral se calcula sobre la suma del equipo.

## Asiento (D3 "gasto del sitio")

`SeatCharge(persona, suscripción, mes) = seat_price × días_vigencia/días_mes` (asignaciones que empiezan/terminan a mitad de mes).

Reparto a proyectos (en `reporting`): proporcional a las **unidades de plan** de esa persona-suscripción-mes por proyecto (según splits de atribución). Si la persona no consumió nada → **"Asiento sin uso"** (señal para dimensionar, D51). Durante el mes el reparto es **provisional**; se fija al cerrar.

**Coste real** de un proyecto = Σ coste variable de sus splits + Σ parte de asiento asignada.

## Conversión a EUR

- Consumos: FX del día de `occurredAt` (Europe/Madrid).
- Asientos: FX del último día del mes.
- Todo importe guarda `fx_rate_id` y `price_version_id` usados.

## Cierre de periodo (D21, D50)

1. Checklist (desde el día 25): por persona, bandeja vacía y horas confirmadas; alias de modelos sin confirmar = 0; consumos sin valorar = 0.
2. `closePeriod(YYYY-MM)` (manager): recalcula asientos definitivos, materializa `period_snapshots` (importes finales por persona/proyecto/partida/work item/modelo) y marca el periodo `closed`.
3. Periodo cerrado: ingesta tardía de ese mes se guarda pero **no altera** el snapshot; aparece como "ingesta tardía" en el siguiente cierre o al reabrir.
4. Reapertura: solo manager, motivo obligatorio, auditada; al recerrar se regenera snapshot (versión +1).

## Sugerencias de dimensionamiento (D51)

Calculadas en `reporting`, siempre explicadas y nunca automáticas:
- Uso medio 3 meses vs incluido por persona-plan (infrautilizado < 30 %, saturado > 90 %).
- Asientos sin uso.
- Coste simulado del mismo consumo en otra suscripción (mismos tokens × tarifa de la otra), p. ej. "Tus 4,2M tokens de Sonnet en Claude Code costarían X en créditos Copilot".
