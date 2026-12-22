# 06 · Valoración

Cada consumo se valora de tres formas (D3) y se guarda en **unidades brutas**; el dinero se calcula aparte con tablas **fechadas** (D15). Revalorar = volver a ejecutar, nunca editar eventos.

Forge mide el **gasto en uso de modelos**. Licencias, asientos, cuotas incluidas y límites de uso se gestionan en las herramientas corporativas y **no se modelan** (D81).

## Las tres cifras

| Cifra | Pregunta que responde | Moneda |
|---|---|---|
| **Unidades** | ¿Cuánto he consumido, en la unidad de la suscripción? | créditos (Copilot, Kiro) o USD medidos (Claude Ent, LiteLLM) |
| **Coste** | ¿Cuánto le cuesta a Hiberus este uso? Es lo que se imputa al proyecto/cliente | EUR |
| **Tarifa API** | ¿Cuánto costaría por API directa del proveedor del modelo? (referencia) | EUR |

## Suscripciones (D81)

Una **suscripción** es la forma en que Hiberus paga el uso de modelos. Solo importa su **unidad**:

- `credits`: el uso se mide en créditos y cada crédito tiene un **precio fechado** (`subscription_unit_prices`). Copilot: 1 crédito = 0,01 $.
- `usd`: el uso se mide directamente en USD (tokens × tarifa API, o el coste que reporte el harness). ChatGPT, Claude Enterprise y LiteLLM → TensorX.

## Datos de referencia (módulo `pricing`)

| Tabla | Fuente | Frecuencia |
|---|---|---|
| `price_versions(provider, model_key, components, valid_from)` | models.dev (job `pricing.snapshot`) | diaria; solo inserta si cambia |
| `catalog_models(provider, model_key, match_key, model_id, …, last_seen_on)` | models.dev (job `pricing.snapshot`) | diaria; un modelo que desaparece se conserva (D137) |
| `fx_rates(date, usd_eur, source)` | BCE | diaria; `carried` los días sin publicación (D137) |
| `models(id, vendor, api_price_provider)` + `model_aliases(raw, tool?, model_id, status)` | coincidencia automática con `catalog_models` (D139) + decisión del manager en Catálogo (D140) | al aparecer alias nuevo, al valorar |
| `subscriptions(id, code, name, unit, fallback_price_provider?, use_api_price)` | seed | rara vez |
| `subscription_unit_prices(subscription, unit_price_usd, valid_from)` | seed + SPA (manager), solo suscripciones `credits` | rara vez |

`api_price_provider` del modelo: el proveedor "de primera mano" para la tarifa API. Modelos Anthropic → `anthropic`; OpenAI → `openai`; modelos de pesos abiertos servidos por LiteLLM → `tensorx` (D29, models.dev lo incluye). Se fija al crear el modelo con la regla de D139.

`fallback_price_provider` de la suscripción: proveedor de models.dev con el que se valora cuando no hay coste reportado (o es 0). Seed: Copilot → `github-copilot`, LiteLLM → `tensorx`. Así el dominio no nombra herramientas.

### Seed inicial de suscripciones (vigencia 2026-06-01, editable)

| Subscription | Unidad | Precio por unidad |
|---|---|---|
| Copilot | `credits` | 0,01 $/crédito |
| ChatGPT (migración `0015`) | `usd` | Tarifa API del modelo |
| Claude Enterprise | `usd` | — (tarifa API) |
| LiteLLM → TensorX | `usd` | — (tarifa TensorX) |
| Kiro (fase posterior) | `credits` | a fijar al incorporarlo |

**Codex con Copilot.** Para `codex + vscode-proxy`, el [registro de Agent Host](../research/harness-probes.md#prueba-con-licencia-de-copilot) aporta tokens. El servidor aplica la regla común de Copilot para consumos sin créditos reportados. Usa la tarifa de `github-copilot` y, si falta, la nativa del modelo. Divide el importe por el precio vigente del crédito y marca las unidades como `calculated`. La cifra estima el consumo y puede diferir del cargo de GitHub.

**ChatGPT.** Por decisión del manager (15-12-2026, issue #1), se imputa a los proyectos el coste equivalente de los tokens a tarifa API del día para `codex + openai` y `opencode + openai`. Este importe puede superar la cuota pagada. La suscripción usa `use_api_price = true`, solo válido en USD y sin proveedor de respaldo. Se conserva cualquier importe reportado por la herramienta en el evento original. La valoración sigue las reglas comunes de alias, tarifas y cambio de divisa.

## Valoración por consumo

```
tokensCost(model, provider, date) = Σ tokens_k × price_k / 1e6     (k ∈ input, output, cacheRead, cacheWrite5m, cacheWrite1h, reasoning; disjuntos, D111)
```
Reglas de precio: `cacheWrite1h` usa su componente si existe, si no `2 × input`; `cacheWrite5m` → `cache_write` o `1.25 × input`; `reasoning` sin precio propio → `output`; `cacheRead` sin precio propio → `input` (sin un descuento que no se publica); un precio vale si su entrada o su salida es > 0; de `tiers` (`tier.type = context`) aplica el de mayor `size` que el prompt **supera**, y sin `tiers`, `context_over_200k` cuando el prompt pasa de 200.000; aplicar `context_over_200k`/`tiers` si el prompt los supera (prompt = `input + cacheRead + cacheWrite5m + cacheWrite1h`; al superarlo, **todos** los componentes de esa llamada usan el precio del tramo, como factura Anthropic; `over_200k` y `tiers` se guardan con la misma forma que en models.dev); si `speed = fast` (campo de la raíz del evento) (*fast mode* de Anthropic, D57), multiplicar **todos** los componentes por `fast_mode_multiplier` del modelo (por defecto **2**; models.dev no lo publica). Verificado en la documentación oficial de Anthropic (2026-12-06): fast mode = 2× en Opus 5.5 (8/40 $ frente a 4/20 $), Opus 5, Fable 5.2 y Mythos 5.2; se aplica en todo el contexto (también > 200k) y los multiplicadores de caché van encima. En Claude Enterprise el fast mode se paga siempre de los créditos de uso de la organización, a esas tarifas.

| Suscripción | Unidades | Coste (USD) |
|---|---|---|
| Copilot (`credits`) | `reported.credits` (exacto: el recolector lo deriva del nano AIU) · si no hay: `tokensCost(model, fallback_price_provider) / unit_price` (marcar `calculated`); si models.dev no tiene precio > 0 para ese proveedor y modelo → `api_price_provider` (comprobado en P2.2a, 2026-12-11: models.dev publica precio > 0 para los 33 modelos de `github-copilot`; el salto a `api_price_provider` queda para los que falten) | unidades × `unit_price_usd` de la fecha → **créditos × 0,01 $** |
| Kiro (`credits`, fase posterior) | `reported.credits` | unidades × `unit_price_usd` |
| ChatGPT (`usd`) | `tokensCost(model, api_price_provider)`, incluso con `reported.costUsd` positivo | = unidades |
| Claude Enterprise (`usd`) | `reported.costUsd` si existe y > 0; si no `tokensCost(model, api_price_provider)` | = unidades |
| LiteLLM (`usd`) | `reported.costUsd` si > 0 (con la configuración global de opencode, tokens × su precio, D101); si no `tokensCost(model, fallback_price_provider)` (D29) | = unidades |

Modelo **por decidir** (alias `pending`): el uso queda **sin valorar** aunque traiga créditos o coste, con el motivo `model_pending` (D144); bloquea el cierre. Modelo **sin precio** (`unpriced`, D103): en una suscripción `credits` el coste sale de los créditos reportados y solo falta la tarifa API («n/d»); en una suscripción `usd` sin coste reportado, el uso vale **0 €**, sus unidades se marcan `unpriced` y se cuenta como «uso sin precio», visible en el Cierre de mes y en el informe de cliente.

El **coste** de un uso es estable desde que se valora: no depende de lo que la persona gaste en el resto del mes (D81). Es la cifra que se muestra en **todas partes**: statusline, «Horas», comentario de PR, dashboards e informe cliente (D61). **Coste** de una tarea, proyecto o cliente = Σ coste de los usos imputados a sus tareas (sin repartos, D85).

**Tarifa API** (todas): `tokensCost(model, api_price_provider, date)`. Si la fuente no da tokens (Kiro) → tarifa API **estimada** a partir de créditos (fase posterior) y marcado `estimated`.

## Conversión a EUR

- Consumos: el **último tipo publicado** por el BCE en o antes del día de `occurredAt` (Europe/Madrid) (D141). Un uso de fin de semana o festivo toma el del último día hábil; uno de hoy antes de que publique el BCE (≈16:00), el de ayer. Nunca una fila arrastrada (`carried`), que puede cambiar: el euro de una valoración no se mueve solo. Cuando llega el tipo de hoy no se revalora.
- Toda valoración guarda la fecha del tipo de cambio (`fx_rate_date`, siempre una fila `published`) y las versiones de precio (`price_version_id`, `api_price_version_id`) usadas.
- **Redondeo** (D142): cada valoración se guarda con 6 decimales (coste y tarifa API en USD; unidades calculadas con 9) y los euros (`cost_usd × usd_eur`) también con 6. Se suma sin redondear y se redondea a céntimos **solo al presentar**; un total es el redondeo de la suma exacta.

## Barrido `valuation.value` (D102, D143, D144)

1. **Lo nuevo**: los usos nuevos o con medidas sustituidas (D56, en cualquier mes) que devuelve `usage.changedAfter(cursor)`; el cursor (`value_cursor`) avanza en la misma transacción que las valoraciones.
2. **Lo pendiente**: los usos de `pending_valuations`, por si ya se pueden valorar (un alias decidido, un tipo publicado…).
3. **La revaloración** de los meses abiertos, si cambió la huella de pricing (alias decididos, suscripciones, precios por crédito, versiones de precio) o de `channel_mappings` desde la última pasada que terminó bien (D117). Solo se escribe lo que cambia (`version + 1`).

Motivos de un uso sin valorar (lista cerrada, D144): `no_subscription`, `model_pending`, `no_price`, `no_unit_price`, `no_fx`. Se dispara cada 5 min, al arrancar el worker y cuando la ingesta guarda algo nuevo o corregido (cola `stately`: nunca dos a la vez). Repetirlo no cambia nada. Si quedan pendientes `no_fx` (usos más antiguos que el FX cargado), encola `pricing.snapshot`, como mucho una vez por hora, para rellenar el hueco.

## Cierre de periodo (D21, D50)

1. Checklist (desde el día 25; la fecha objetivo de cierre es el 2.º día laborable del mes siguiente según el calendario laboral, D100, D108): alias de modelos **sin decidir** = 0 (un alias `unpriced` cuenta como decidido, D58) y consumos sin valorar = 0, que **bloquean** el cierre; por persona, **días con actividad confirmados** en «Horas» (D62), que **no bloquean**: el manager confirma que cierra con ellos como están (sin casilla: «Cerrar» enseña primero cómo quedará el mes y se confirma con «Cerrar así», `visual-direction.md` § Cierre), imputados por rama o "Sin imputar" y sin horas en Redmine (D50); aviso de dispositivos sin conexión desde antes de fin de mes, que tampoco bloquea (D55), y de recolectores en pausa desde antes de fin de mes, que tampoco bloquean: sus datos llegarán como ajuste (D104).
2. `closePeriod(YYYY-MM)` (manager): solo un mes terminado, desde el del lanzamiento y con el anterior cerrado (D192). En una transacción con el bloqueo advisory exclusivo del mes (D193) vuelve a mirar los bloqueos, materializa `period_snapshots` (importes finales por persona/cliente/proyecto/partida/work item/suscripción/modelo/herramienta, con los usos sin precio), congela las horas de Redmine del mes por tarea en `period_snapshot_hours` (D195), publica los ajustes de los meses cerrados anteriores (paso 3) y marca el periodo `closed`. La revaloración, el recálculo de la imputación y confirmar o reabrir un día toman el bloqueo compartido del mes y no escriben si lo ven cerrado.
3. Periodo cerrado (D55): los consumos tardíos de ese mes, y los consumos cuyas medidas sustituye un `parserRev` mayor (D56, D104), se **imputan y valoran con normalidad** pero **no alteran** su snapshot. Al cerrar el mes siguiente se añade una línea **"Ajustes de meses anteriores"** = (mes cerrado vivo) − (su snapshot, última versión) − (ajustes de ese mes ya publicados en la última versión de otros cierres), con las dimensiones del snapshot y guardada con `adjusts_period` (D194), para no contar nada dos veces. Como los precios y las imputaciones de un mes cerrado ya no se recalculan, lo vivo solo cambia por usos tardíos, medidas sustituidas y tareas movidas de proyecto (D119).
4. Reapertura: solo manager, motivo obligatorio, auditada y **solo del último mes cerrado** (sus ajustes aún no se han publicado en ningún cierre posterior); los meses anteriores se corrigen vía ajustes. Mientras está reabierto, los tardíos entran directamente; al recerrar se regenera el snapshot (versión +1).
5. Mes cerrado con días sin confirmar (D196): sus días no se confirman, reabren ni editan (409 `period_closed`) y salen de los recordatorios; las horas de días confirmados antes del cierre que esperan su envío a Redmine se siguen enviando. Pasada la fecha objetivo con el mes abierto, la cuenta atrás dice «cierre pendiente» (`daysLeft: null`).
