# 06 · Valoración

Cada consumo se valora de tres formas (D3) y se guarda en **unidades brutas**; el dinero se calcula aparte con tablas **fechadas** (D15). Revalorar = volver a ejecutar, nunca editar eventos.

## Las tres cifras

| Cifra | Pregunta que responde | Moneda |
|---|---|---|
| **Unidades de plan** | ¿Cuánto he gastado de mi plan? | créditos (Copilot, Kiro) o USD medidos (Claude Ent, LiteLLM) |
| **Coste** | ¿Cuánto le cuesta a Hiberus este uso? Es lo que se imputa al proyecto/cliente | EUR |
| **Catálogo** | ¿Cuánto costaría por API directa del proveedor del modelo? (referencia) | EUR |

Además, por persona-plan-mes: **Asiento sin consumir** = la parte del asiento que no se ha convertido en uso. Es **coste del área**, no se imputa a clientes (D61).

**Cuadre** (siempre): Σ coste de los usos + Σ asiento sin consumir = Σ lo pagado a los vendors (asientos + extra).

## Datos de referencia (módulo `pricing`)

| Tabla | Fuente | Frecuencia |
|---|---|---|
| `price_versions(provider, model, components, valid_from)` | models.dev (job `pricing.snapshot`) | diaria; solo inserta si cambia |
| `fx_rates(date, usd_eur)` | BCE | diaria |
| `models(id, vendor, catalog_provider)` + `model_aliases(raw, tool?, model_id, status)` | models.dev + confirmación manual | al aparecer alias nuevo |
| `subscriptions(id, name, billing_model, unit, fallback_price_provider?)` | seed + SPA | rara vez |
| `plan_templates(subscription, seat_price_usd, included_units, overage_unit_price_usd, overage_allowed, nominal_unit_value_usd, valid_from)` | SPA (manager) | rara vez |
| `plan_assignments(person, template, valid_from, valid_to, overrides)` | SPA (manager), explícitas (D26) | altas/bajas |

`catalog_provider` del modelo: el proveedor "de primera mano" para precio catálogo. Modelos Anthropic → `anthropic`; OpenAI → `openai`; modelos de pesos abiertos servidos por LiteLLM → `tensorx` (D29, models.dev lo incluye).

`fallback_price_provider` de la suscripción: proveedor de models.dev con el que se valora cuando no hay coste reportado (o es 0). Seed: Copilot → `github-copilot`, LiteLLM → `tensorx`. Así el dominio no nombra herramientas.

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
Reglas de precio: `cacheWrite1h` usa su componente si existe, si no `2 × input`; `cacheWrite5m` → `cache_write` o `1.25 × input`; `reasoning` sin precio propio → `output`; aplicar `context_over_200k`/`tiers` si el prompt los supera; si `tokens.speed = fast` (*fast mode* de Anthropic, D57), multiplicar **todos** los componentes por `fast_mode_multiplier` del modelo (por defecto **2**; models.dev no lo publica). Verificado en la documentación oficial de Anthropic (2026-12-06): fast mode = 2× en Opus 5.5 (8/40 $ frente a 4/20 $), Opus 5, Fable 5.2 y Mythos 5.2; se aplica en todo el contexto (también > 200k) y los multiplicadores de caché van encima. En Claude Enterprise el fast mode se paga siempre de los créditos de uso de la organización, a esas tarifas.

| BillingModel | Unidades de plan | Coste (USD) |
|---|---|---|
| `credit_pool` (Copilot) | `reported.credits` (exacto: el recolector lo deriva del nano AIU; 1 crédito = 0,01 $) · si no hay: `tokensCost(model, fallback_price_provider o catalog_provider) × 100` (marcar `calculated`) | parte incluida × `nominal_unit_value` + parte de exceso × `overage_unit_price` → en Copilot ambos 0,01 $, así que **créditos × 0,01 $** |
| `credit_pool` (Kiro) | `reported.credits` | parte incluida × 0,02 $ + parte de exceso × 0,04 $ |
| `seat_plus_metered` (Claude Ent) | `tokensCost(model, catalog_provider)` en USD (o `reported.costUsd` si existe y > 0) | = unidades (el asiento no incluye uso) |
| `metered` (LiteLLM) | `reported.costUsd` si > 0; si no `tokensCost(model, fallback_price_provider)` (D29) | = unidades |

El **coste** de un uso es estable desde que se valora (no depende de lo que se gaste el resto del mes, salvo el reparto incluido/exceso de Kiro) → es la cifra que se muestra en **todas partes**: statusline, "Mi día", comentario de PR, dashboards e informe cliente (D61).

**Catálogo** (todas): `tokensCost(model, catalog_provider, date)`. Si la fuente no da tokens (Kiro) → catálogo **estimado** a partir de créditos (fase posterior) y marcado `estimated`.

### Exceso en `credit_pool`

El exceso es **por persona** (D53): lo que cada persona gasta por encima de los créditos incluidos en su plan, que se factura al área. Los límites de gasto los aplica la herramienta corporativa (nadie puede superarlos), así que Forge **no los modela**. Se calcula por `(person, subscription, month)`, **sin depender del orden de llegada** (D54):

```
U = Σ plan_units of the month         -- unidades de plan del mes
I = included_units                    -- incluido (plantilla u override de la asignación)
O = max(0, U − I)                     -- exceso del mes
overage_units_part  = event_plan_units × O / U
included_units_part = event_plan_units − overage_units_part
```

Cuando el precio de exceso = valor nominal (Copilot), este reparto no cambia el coste: solo sirve para informar del extra facturado al área por persona.

- `overage_allowed = false` → el exceso no tiene coste (`O` cuenta como 0).
- Cualquier consumo nuevo de un mes abierto recalcula ese persona-suscripción-mes completo (job `valuation.overage`, con debounce).

## Asiento y asiento sin consumir (D61)

En los planes con unidades incluidas (Copilot, Kiro) el asiento **es uso prepagado**: 39 $ = 3.900 créditos. Cada uso ya lleva su coste (créditos × 0,01 $), así que el asiento **no se reparte** entre proyectos. Solo queda por contabilizar lo que no se llegó a usar:

```
seat_cost_usd         = seat_price_usd × active_days / days_in_month     -- altas/bajas a mitad de mes
consumed_included_usd = min(U, prorated_included_units) × nominal_unit_value_usd
unused_seat_usd       = max(0, seat_cost_usd − consumed_included_usd)
```

- Copilot, Ana usa 2.000 créditos: 20 $ imputados a sus proyectos + **19 $ sin consumir**. Pepe usa 6.000: 60 $ imputados (39 incluidos + 21 extra), 0 $ sin consumir.
- Claude Enterprise (`seat_plus_metered`): el asiento **no incluye uso** → los 20 $ son siempre asiento sin consumir.
- El asiento sin consumir se imputa al proyecto interno **"Licencias"** del cliente interno (coste del área, D61). No aparece en informes de cliente; sí en Dimensionar planes y en el cierre (señal de plan sobredimensionado, D51).
- Durante el mes es provisional (job `valuation.seats` diario); se fija al cerrar.
- **Coste** de un proyecto = Σ coste de sus usos (según splits de atribución).

## Conversión a EUR

- Consumos: FX del día de `occurredAt` (Europe/Madrid).
- Asientos y asiento sin consumir: FX del último día del mes.
- Todo importe guarda `fx_rate_id` y `price_version_id` usados.

## Cierre de periodo (D21, D50)

1. Checklist (desde el día 25): por persona, **días con actividad confirmados** en "Mi día" (D62); alias de modelos **sin decidir** = 0 (un alias `no_catalog` cuenta como decidido, D58); consumos sin valorar = 0; aviso de dispositivos sin conexión desde antes de fin de mes (D55).
2. `closePeriod(YYYY-MM)` (manager): fija el asiento sin consumir definitivo, materializa `period_snapshots` (importes finales por persona/proyecto/partida/work item/modelo) y marca el periodo `closed`.
3. Periodo cerrado (D55): los consumos tardíos de ese mes se **imputan y valoran con normalidad** pero **no alteran** su snapshot. Al cerrar el mes siguiente se añade una línea **"Ajustes de meses anteriores"** por proyecto = (mes cerrado recalculado con los tardíos) − (su snapshot). Si se reabre el mes, los tardíos entran directamente.
4. Reapertura: solo manager, motivo obligatorio, auditada; al recerrar se regenera snapshot (versión +1).

## Sugerencias de dimensionamiento (D51)

Calculadas en `reporting`, siempre explicadas y nunca automáticas:
- Uso medio 3 meses vs incluido por persona-plan (infrautilizado < 30 %, saturado > 90 %).
- Asiento sin consumir por persona-plan (importe y % del asiento).
- Coste simulado del mismo consumo en otra suscripción (mismos tokens × tarifa de la otra), p. ej. "Tus 4,2M tokens de Sonnet en Claude Code costarían X en créditos Copilot".
