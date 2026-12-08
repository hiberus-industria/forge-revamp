# 06 · Valoración

Cada consumo se valora de tres formas (D3) y se guarda en **unidades brutas**; el dinero se calcula aparte con tablas **fechadas** (D15). Revalorar = volver a ejecutar, nunca editar eventos.

Forge mide el **gasto en uso de modelos**. Licencias, asientos, cuotas incluidas y límites de uso se gestionan en las herramientas corporativas y **no se modelan** (D81).

## Las tres cifras

| Cifra | Pregunta que responde | Moneda |
|---|---|---|
| **Unidades** | ¿Cuánto he consumido, en la unidad de la suscripción? | créditos (Copilot, Kiro) o USD medidos (Claude Ent, LiteLLM) |
| **Coste** | ¿Cuánto le cuesta a Hiberus este uso? Es lo que se imputa al proyecto/cliente | EUR |
| **Catálogo** | ¿Cuánto costaría por API directa del proveedor del modelo? (referencia) | EUR |

## Suscripciones (D81)

Una **suscripción** es la forma en que Hiberus paga el uso de modelos. Solo importa su **unidad**:

- `credits`: el uso se mide en créditos y cada crédito tiene un **precio fechado** (`subscription_unit_prices`). Copilot: 1 crédito = 0,01 $.
- `usd`: el uso se mide directamente en USD (tokens × tarifa API, o el coste que reporte el harness). Claude Enterprise y LiteLLM → TensorX.

## Datos de referencia (módulo `pricing`)

| Tabla | Fuente | Frecuencia |
|---|---|---|
| `price_versions(provider, model_key, components, valid_from)` | models.dev (job `pricing.snapshot`) | diaria; solo inserta si cambia |
| `fx_rates(date, usd_eur)` | BCE | diaria |
| `models(id, vendor, catalog_provider)` + `model_aliases(raw, tool?, model_id, status)` | models.dev + confirmación manual | al aparecer alias nuevo |
| `subscriptions(id, code, name, unit, fallback_price_provider?)` | seed + SPA (Catálogo › Canales) | rara vez |
| `subscription_unit_prices(subscription, unit_price_usd, valid_from)` | seed + SPA (manager), solo suscripciones `credits` | rara vez |

`catalog_provider` del modelo: el proveedor "de primera mano" para precio catálogo. Modelos Anthropic → `anthropic`; OpenAI → `openai`; modelos de pesos abiertos servidos por LiteLLM → `tensorx` (D29, models.dev lo incluye).

`fallback_price_provider` de la suscripción: proveedor de models.dev con el que se valora cuando no hay coste reportado (o es 0). Seed: Copilot → `github-copilot`, LiteLLM → `tensorx`. Así el dominio no nombra herramientas.

### Seed inicial de suscripciones (vigencia 2026-06-01, editable)

| Subscription | Unidad | Precio por unidad |
|---|---|---|
| Copilot | `credits` | 0,01 $/crédito |
| Claude Enterprise | `usd` | — (tarifa API) |
| LiteLLM → TensorX | `usd` | — (tarifa TensorX) |
| Kiro (fase posterior) | `credits` | a fijar al incorporarlo |

## Valoración por consumo

```
tokensCost(model, provider, date) = Σ tokens_k × price_k / 1e6     (k ∈ input, output, cacheRead, cacheWrite5m, cacheWrite1h, reasoning)
```
Reglas de precio: `cacheWrite1h` usa su componente si existe, si no `2 × input`; `cacheWrite5m` → `cache_write` o `1.25 × input`; `reasoning` sin precio propio → `output`; aplicar `context_over_200k`/`tiers` si el prompt los supera; si `tokens.speed = fast` (*fast mode* de Anthropic, D57), multiplicar **todos** los componentes por `fast_mode_multiplier` del modelo (por defecto **2**; models.dev no lo publica). Verificado en la documentación oficial de Anthropic (2026-12-06): fast mode = 2× en Opus 5.5 (8/40 $ frente a 4/20 $), Opus 5, Fable 5.2 y Mythos 5.2; se aplica en todo el contexto (también > 200k) y los multiplicadores de caché van encima. En Claude Enterprise el fast mode se paga siempre de los créditos de uso de la organización, a esas tarifas.

| Suscripción | Unidades | Coste (USD) |
|---|---|---|
| Copilot (`credits`) | `reported.credits` (exacto: el recolector lo deriva del nano AIU) · si no hay: `tokensCost(model, fallback_price_provider) / unit_price` (marcar `calculated`); si models.dev no tiene precio > 0 para ese proveedor y modelo → `catalog_provider` (verificar en P2.2) | unidades × `unit_price_usd` de la fecha → **créditos × 0,01 $** |
| Kiro (`credits`, fase posterior) | `reported.credits` | unidades × `unit_price_usd` |
| Claude Enterprise (`usd`) | `reported.costUsd` si existe y > 0; si no `tokensCost(model, catalog_provider)` | = unidades |
| LiteLLM (`usd`) | `reported.costUsd` si > 0; si no `tokensCost(model, fallback_price_provider)` (D29) | = unidades |

El **coste** de un uso es estable desde que se valora: no depende de lo que la persona gaste en el resto del mes (D81). Es la cifra que se muestra en **todas partes**: statusline, «Horas», comentario de PR, dashboards e informe cliente (D61). **Coste** de una tarea, proyecto o cliente = Σ coste de los usos imputados a sus tareas (sin repartos, D85).

**Catálogo** (todas): `tokensCost(model, catalog_provider, date)`. Si la fuente no da tokens (Kiro) → catálogo **estimado** a partir de créditos (fase posterior) y marcado `estimated`.

## Conversión a EUR

- Consumos: FX del día de `occurredAt` (Europe/Madrid).
- Todo importe guarda `fx_rate_id` y `price_version_id` usados.

## Cierre de periodo (D21, D50)

1. Checklist (desde el día 25): alias de modelos **sin decidir** = 0 (un alias `no_catalog` cuenta como decidido, D58) y consumos sin valorar = 0, que **bloquean** el cierre; por persona, **días con actividad confirmados** en «Horas» (D62), que **no bloquean**: el manager marca que cierra con ellos como están, imputados por rama o "Sin imputar" y sin horas en Redmine (D50); aviso de dispositivos sin conexión desde antes de fin de mes, que tampoco bloquea (D55).
2. `closePeriod(YYYY-MM)` (manager): materializa `period_snapshots` (importes finales por persona/proyecto/partida/work item/modelo) y marca el periodo `closed`.
3. Periodo cerrado (D55): los consumos tardíos de ese mes se **imputan y valoran con normalidad** pero **no alteran** su snapshot. Al cerrar el mes siguiente se añade una línea **"Ajustes de meses anteriores"** por proyecto = (mes cerrado recalculado con los tardíos) − (su snapshot) − (ajustes de ese mes ya publicados en cierres anteriores), para no contar nada dos veces.
4. Reapertura: solo manager, motivo obligatorio, auditada y **solo del último mes cerrado** (sus ajustes aún no se han publicado en ningún cierre posterior); los meses anteriores se corrigen vía ajustes. Mientras está reabierto, los tardíos entran directamente; al recerrar se regenera el snapshot (versión +1).
