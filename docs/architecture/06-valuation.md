# 06 · Valoración

Cada consumo se valora de tres formas (D3) y se guarda en **unidades brutas**; el dinero se calcula aparte con tablas **fechadas** (D15). Revalorar = volver a ejecutar, nunca editar eventos.

Forge mide el **gasto en uso de modelos**. Licencias, asientos, cuotas incluidas y límites de uso se gestionan en las herramientas corporativas y **no se modelan** (D81).

## Las tres cifras

| Cifra | Pregunta que responde | Moneda |
|---|---|---|
| **Unidades** | ¿Cuánto he consumido, en la unidad de la suscripción? | créditos (Copilot, Kiro) o USD medidos (Claude Ent, LiteLLM, Codex de terminal) |
| **Coste** | ¿Cuánto le cuesta a Hiberus este uso? Es lo que se imputa al proyecto/cliente | EUR |
| **Tarifa API** | ¿Cuánto costaría por API directa del proveedor del modelo? (referencia) | EUR |

## Suscripciones (D81)

Una **suscripción** es la vía por la que se paga el uso de modelos; casi siempre la paga Hiberus (`paid_by_company`). Importan si la paga Hiberus (si no, su uso cuesta 0 €, D213) y su **unidad**:

- `credits`: el uso se mide en créditos y cada crédito tiene un **precio fechado** (`subscription_unit_prices`). Copilot: 1 crédito = 0,01 $.
- `usd`: el uso se mide directamente en USD (tokens × tarifa API, o el coste que reporte el harness). Claude Enterprise, LiteLLM → TensorX y Codex de terminal (a 0 €, D213).

## Datos de referencia (módulo `pricing`)

| Tabla | Fuente | Frecuencia |
|---|---|---|
| `price_versions(provider, model_key, components, valid_from)` | models.dev (job `pricing.snapshot`) | diaria; solo inserta si cambia |
| `catalog_models(provider, model_key, match_key, model_id, …, last_seen_on)` | models.dev (job `pricing.snapshot`) | diaria; un modelo que models.dev retira se conserva (D137) |
| `fx_rates(date, usd_eur, source)` | BCE | diaria; `carried` los días sin publicación (D137) |
| `models(id, vendor, api_price_provider)` + `model_aliases(raw, tool?, model_id, status)` | coincidencia automática con `catalog_models` (D139) + decisión del manager en Catálogo (D140) | al aparecer alias nuevo, al valorar |
| `subscriptions(id, code, name, unit, fallback_price_provider?, paid_by_company)` | seed | rara vez |
| `subscription_unit_prices(subscription, unit_price_usd, valid_from)` | seed + SPA (manager), solo suscripciones `credits` | rara vez |

`api_price_provider` del modelo: el proveedor "de primera mano" para la tarifa API. Modelos Anthropic → `anthropic`; OpenAI → `openai`; modelos de pesos abiertos servidos por LiteLLM → `tensorx` (D29, models.dev lo incluye). Se fija al crear el modelo con la regla de D139: el proveedor de respaldo es el de la suscripción del canal o, si lo crea un manager al decidir un alias, el de la suscripción que más lo usa.

`fallback_price_provider` de la suscripción: proveedor de models.dev con el que se valora cuando no hay coste reportado (o es 0). Seed: Copilot → `github-copilot`, LiteLLM → `tensorx`. Así el dominio no nombra herramientas.

### Seed inicial de suscripciones (vigencia 2026-06-01, editable)

| Subscription | Unidad | Precio por unidad |
|---|---|---|
| Copilot | `credits` | 0,01 $/crédito |
| Claude Enterprise | `usd` | — (tarifa API) |
| LiteLLM → TensorX | `usd` | — (tarifa TensorX) |
| Codex (cuenta de cada persona) | `usd` | 0 €: no lo paga Hiberus (D213) |
| Kiro (fase posterior) | `credits` | a fijar al incorporarlo |

## Valoración por consumo

```
tokensCost(model, provider, date) = Σ tokens_k × price_k / 1e6     (k ∈ input, output, cacheRead, cacheWrite5m, cacheWrite1h, reasoning; disjuntos, D111)
```
Reglas de precio: `cacheWrite1h` usa su componente si existe, si no `2 × input`; `cacheWrite5m` → `cache_write` o `1.25 × input`; `reasoning` sin precio propio → `output`; `cacheRead` sin precio propio → `input` (sin un descuento que no se publica); un precio vale si su entrada o su salida es > 0; de `tiers` (`tier.type = context`) aplica el de mayor `size` que el prompt **supera**, y sin `tiers`, `context_over_200k` cuando el prompt pasa de 200.000; aplicar `context_over_200k`/`tiers` si el prompt los supera (prompt = `input + cacheRead + cacheWrite5m + cacheWrite1h`; al superarlo, **todos** los componentes de esa llamada usan el precio del tramo, como factura Anthropic; `over_200k` y `tiers` se guardan con la misma forma que en models.dev); si `speed = fast` (campo de la raíz del evento) (*fast mode* de Anthropic, D57), multiplicar **todos** los componentes por `fast_mode_multiplier` del modelo (por defecto **2**; models.dev no lo publica). Verificado en la documentación oficial de Anthropic (2026-12-06): fast mode = 2× en Opus 5.5 (8/40 $ frente a 4/20 $), Opus 5, Fable 5.2 y Mythos 5.2; se aplica en todo el contexto (también > 200k) y los multiplicadores de caché van encima. En Claude Enterprise el fast mode se paga siempre de los créditos de uso de la organización, a esas tarifas.

| Suscripción | Unidades | Coste (USD) |
|---|---|---|
| Copilot (`credits`) | `reported.credits` (exacto: el traductor lo deriva del nano AIU) · si no hay: `tokensCost(model, fallback_price_provider) / unit_price` (marcar `calculated`); si models.dev no tiene precio > 0 para ese proveedor y modelo → `api_price_provider` (models.dev publica precio > 0 para los 33 modelos de `github-copilot`, comprobado el 2026-12-11) | unidades × `unit_price_usd` de la fecha → **créditos × 0,01 $** |
| Kiro (`credits`, fase posterior) | `reported.credits` | unidades × `unit_price_usd` |
| Claude Enterprise (`usd`) | `reported.costUsd` si existe y > 0; si no `tokensCost(model, api_price_provider)` | = unidades |
| LiteLLM (`usd`) | `reported.costUsd` si > 0 (con la configuración global de opencode, tokens × su precio, D101); si no `tokensCost(model, fallback_price_provider)` (D29); si ese proveedor no publica precio, con `api_price_provider` (D144) | = unidades |
| Codex (`usd`, cuenta de cada persona) | `tokensCost(model, api_price_provider)` | **0**, siempre: su suscripción lleva `paid_by_company = false`. Su tarifa API se muestra; no suma al coste de Hiberus ni al informe del cliente (D213): se guarda en el snapshot y el informe, también el Excel, no lee sus filas (ni coste, ni tarifa API, ni usos, ni ajustes) |

Modelo **por decidir** (alias `pending`): el uso queda **sin valorar** aunque traiga créditos o coste, con el motivo `model_pending` (D144); bloquea el cierre. Modelo **sin precio** (`unpriced`, D103): en una suscripción `credits` el coste sale de los créditos reportados y solo falta la tarifa API («n/d»); en una suscripción `usd` sin coste reportado, el uso vale **0 €**, sus unidades se marcan `unpriced` y se cuenta como «uso sin precio», visible en el Cierre de mes y en el informe de cliente.

El **coste** de un uso es estable desde que se valora: no depende de lo que la persona gaste en el resto del mes (D81). Es la cifra que se muestra en **todas partes**: statusline, «Horas», comentario de PR, dashboards e informe cliente (D61). **Coste** de una tarea, proyecto o cliente = Σ coste de los usos imputados a sus tareas (sin repartos, D85).

**Tarifa API** (todas): `tokensCost(model, api_price_provider, date)`. Si la fuente no da tokens (Kiro) → tarifa API **estimada** a partir de créditos (fase posterior) y marcado `estimated`.

## Conversión a EUR

- Consumos: el **último tipo publicado** por el BCE en o antes del día de `occurredAt` (Europe/Madrid) (D141). Un uso de fin de semana o festivo toma el del último día hábil; uno de hoy, hasta que `pricing.snapshot` trae el tipo del día (17:30), el del día hábil anterior. Nunca una fila arrastrada (`carried`), que puede cambiar: el euro de una valoración no se mueve solo. Cuando llega el tipo de hoy no se revalora.
- Toda valoración guarda la fecha del tipo de cambio (`fx_rate_date`, siempre una fila `published`) y las versiones de precio (`price_version_id`, `api_price_version_id`) usadas.
- **Redondeo** (D142): cada valoración se guarda con 6 decimales (coste y tarifa API en USD; unidades calculadas en créditos, con 9) y los euros (`cost_usd × usd_eur`) también con 6. Se suma sin redondear y se redondea a céntimos **solo al presentar**; un total es el redondeo de la suma exacta.

## Barrido `valuation.value` (D102, D143, D144)

1. **Lo nuevo**: los usos nuevos o con medidas sustituidas (D56, en cualquier mes) que devuelve `usage.changedAfter(cursor)`; el cursor (`value_cursor`) avanza en la misma transacción que las valoraciones.
2. **Lo pendiente**: los usos de `pending_valuations`, por si ya se pueden valorar (un alias decidido, un tipo publicado…).
3. **La revaloración** de los meses abiertos, si cambió la huella de pricing (alias decididos, con el proveedor de la tarifa API de su modelo; suscripciones, precios por crédito, versiones de precio) o de `channel_mappings` desde la última pasada que terminó bien (D117). Solo se escribe lo que cambia (`version + 1`).

Motivos de un uso sin valorar (lista cerrada, D144): `no_subscription`, `model_pending`, `no_price`, `no_unit_price`, `no_fx`. Se dispara cada 5 min, al arrancar el worker y cuando la ingesta guarda algo nuevo o corregido (cola `stately`: nunca dos a la vez). Repetirlo no cambia nada. Si quedan pendientes `no_fx` (usos más antiguos que el FX cargado), encola `pricing.snapshot`, como mucho una vez por hora, para rellenar el hueco.

## Cierre de periodo (D21, D50)

1. Checklist (siempre a la vista; la cuenta atrás hasta la fecha objetivo, desde el día 25; la fecha objetivo de cierre es el 2.º día laborable del mes siguiente según el calendario laboral, D100, D108): alias de modelos **sin decidir** = 0 (un alias `unpriced` cuenta como decidido, D58) y consumos sin valorar = 0, que **bloquean** el cierre; por persona, **días con actividad confirmados** en «Horas» (D62), que **no bloquean**: el manager confirma que cierra con ellos como están (sin casilla: «Cerrar» enseña primero cómo quedará el mes y se confirma con «Cerrar así», `visual-direction.md` § Cierre), imputados por rama o "Sin imputar" y sin horas en Redmine (D50); aviso de dispositivos sin conexión desde antes de fin de mes, que tampoco bloquea (D55), y de herramientas sin telemetría o con llamadas que faltan desde antes de fin de mes, que tampoco bloquean: lo que se recupere del diario llegará como ajuste (D104).
2. Cerrar el mes (manager): solo un mes terminado, desde el del lanzamiento y con el anterior cerrado (D192). En una transacción con el bloqueo advisory exclusivo del mes (D193) vuelve a mirar los bloqueos, materializa `period_snapshots` (importes finales por persona/cliente/proyecto/partida/work item/suscripción/modelo/herramienta, con los usos sin precio), congela las horas de Redmine del mes por tarea en `period_snapshot_hours` (D195), publica los ajustes de los meses cerrados anteriores (paso 3) y marca el periodo `closed`. La revaloración, el recálculo de la imputación y confirmar o reabrir un día toman el bloqueo compartido del mes y no escriben si lo ven cerrado.
3. Periodo cerrado (D55): los consumos tardíos de ese mes, y los consumos cuyas medidas sustituye un `parserRev` mayor (D56, D104), se **imputan y valoran con normalidad** pero **no alteran** su snapshot. Al cerrar el mes siguiente se añade, solo de meses desde `FORGE_LAUNCH_DATE` (D214), una línea **"Ajustes de meses anteriores"** = (mes cerrado vivo) − (su snapshot, última versión) − (ajustes de ese mes ya publicados en la última versión de otros cierres), con las dimensiones del snapshot y guardada con `adjusts_period` (D194), para no contar nada dos veces. Como los precios y las imputaciones de un mes cerrado no se recalculan, lo vivo solo cambia por usos tardíos, medidas sustituidas, tareas movidas de proyecto (D119) y proyectos que cambian de cliente (D86). Esto último resta a un cliente lo que suma a otro: cada informe enseña lo suyo y Cierre de mes no enseña un ajuste que suma 0 €.
4. Reapertura: solo manager, motivo obligatorio, auditada y **solo del último mes cerrado** (sus ajustes aún no se han publicado en ningún cierre posterior); los meses anteriores se corrigen vía ajustes. Un mes anterior a `FORGE_LAUNCH_DATE` no se reabre (409 `before_launch`, D214). Mientras está reabierto, los tardíos entran directamente; al recerrar se regenera el snapshot (versión +1).
5. Mes cerrado con días sin confirmar (D196): sus días no se confirman, reabren ni editan (409 `period_closed`) y salen de los recordatorios; las horas de días confirmados antes del cierre que esperan su envío a Redmine se siguen enviando. Pasada la fecha objetivo con el mes abierto, la cuenta atrás dice «cierre pendiente» (`daysLeft: null`).
