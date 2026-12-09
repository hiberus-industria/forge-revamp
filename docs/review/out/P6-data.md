# P6 · Datos y cálculos — matriz cálculo × punto

Pasada P6 del método (`docs/review/audit-method.md`). Filas = cálculos o datos derivados; columnas = lista fija de comprobación. Celdas: `ok` (definido y coherente), `n/a` (no aplica), `Fn` (hallazgo n, ver lista al final), `—` (no definido pero sin efecto práctico).

Columnas: **U** unidad · **P** precisión/tipo · **R** redondeo (dónde/cuándo) · **M** moneda · **TZ** zona horaria (UTC/Madrid, cambio de hora, 23:30 UTC último día) · **N** nulos · **T** tardíos/desordenados · **D** duplicados · **L** límites (=, ±1, 0, vacío, máx.) · **MA** cambio de mes/año · **PC** periodo cerrado · **Rep** reproducibilidad.

| # | Cálculo / dato | U | P | R | M | TZ | N | T | D | L | MA | PC | Rep |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `eventId` (hash por harness) | ok | F1 | n/a | n/a | n/a | ok (sin `message.id` → descarta) | ok | F1 | n/a | n/a | n/a | F1 |
| 2 | Dedupe ingesta / outbox CLI (`accepted/duplicated/superseded`) | n/a | n/a | n/a | n/a | n/a | ok | ok | F28 | n/a | n/a | ok | ok |
| 3 | Sustitución de medidas por `parserRev` mayor | n/a | n/a | n/a | n/a | F4 | ok | ok | ok | ok (igual/menor = no-op) | F4 | ok (vía ajuste) | F4 |
| 4 | Semántica de tokens (input sin caché, output, reasoning) | ok | ok (`bigint`) | n/a | n/a | n/a | ok (ceros + `estimated`) | n/a | F2 | ok (no negativos) | n/a | n/a | F2 |
| 5 | `speed` / fast mode ×2 | ok | ok | n/a | ok | n/a | ok (ausente → standard) | n/a | n/a | ok | n/a | n/a | F3 |
| 6 | `tokensCost` (componentes, cacheWrite 5m/1h, reasoning→output) | ok (USD/1M) | ok | F6 | ok | F8 | ok | n/a | F2 | F7 (tiers, >200k) | n/a | ok | F7 |
| 7 | Créditos Copilot (nano/1e9, `cost×100`, calculados = tokensCost/precio) | ok | — | F6 | ok | n/a | ok | n/a | n/a | F17 (precio 0) | n/a | n/a | ok |
| 8 | Unidades y coste por suscripción (`credits`/`usd`, fallback, `unpriced` = 0 €) | ok | ok (`numeric`) | F6 | ok | F8 | ok | ok | n/a | ok (coste 0 → fallback) | n/a | ok | ok |
| 9 | Tarifa API | ok | ok | F6 | ok | F8 | ok (n/d) | n/a | n/a | F7 | n/a | ok | ok |
| 10 | Precio vigente (`priceAt`, `unitPriceAt`, `valid_from`) | ok | ok | n/a | ok | F8 | ok | ok | ok | — | ok | ok | F8 |
| 11 | FX BCE (`fxAt`, festivos, día de `occurredAt` Madrid) | ok | ok (12,6) | — | ok | F8 | ok (último publicado) | F8 | ok | ok | ok | ok | F8 |
| 12 | Conversión a EUR y sumas (statusline, Horas, PR, dashboards, informe) | ok | ok (18,6) | F6 | ok | ok | ok | ok | ok | — | ok | ok | F6 |
| 13 | `period` (YYYY-MM Madrid) | ok | ok | n/a | n/a | ok | n/a | ok | n/a | ok (23:30 UTC 30-nov → 2026-12) | ok | ok | F4 |
| 14 | Snapshot de cierre (`period_snapshots`) | ok | ok | F6 | ok | ok | ok | ok | ok | n/a | ok | ok | ok |
| 15 | Ajustes de meses anteriores | ok | ok | F6 | ok | ok | ok | ok | F9 | — | F9 | F9 | F9 |
| 16 | Reapertura y recierre (versión +1) | n/a | n/a | n/a | n/a | n/a | n/a | ok | F9 | n/a | ok | F9 | F9 |
| 17 | Ventanas de actividad y horas sugeridas | ok (h/min) | ok (`minutes`, 6,2) | F10 | n/a | F10 | n/a | ok (usos nuevos tras confirmar) | ok | F10 | ok | ok | ok |
| 18 | Jornada del día (`WorkCalendar`, festivo > reducida > general) | ok | ok | n/a | n/a | ok | ok (sin fichero → regla general) | n/a | n/a | ok | ok (aviso desde 1-nov) | n/a | ok |
| 19 | Aviso de jornada (sugeridas + ya imputado en Redmine) | ok | ok | — | n/a | ok | ok | n/a | F11 | F11 | n/a | n/a | ok |
| 20 | Fecha objetivo de cierre y cuenta atrás (desde el día 25) | F12 | ok | n/a | n/a | ok | ok | n/a | n/a | F12 | F12 | ok | ok |
| 21 | Días sin confirmar (recordatorio) | ok | ok | n/a | n/a | ok | n/a | ok | n/a | ok | ok | ok (no bloquea) | ok |
| 22 | Previsión lineal del mes | F13 | F13 | F13 | ok | F13 | F13 | — | n/a | F13 | F14 | n/a | — |
| 23 | Semana de Tu trabajo / gasto del mes | ok | n/a | n/a | n/a | ok | n/a | n/a | n/a | F14 | F14 | n/a | ok |
| 24 | Issue entregada (`deliveredAt`, periodo de su cierre) | ok | ok | n/a | n/a | ok | ok | ok (último cierre) | ok | F15 | ok | ok | F15 |
| 25 | Lo normal (mediana, 6 meses, ≥ 10 por medida) | ok | — | F20 | ok | ok | ok | ok | ok | F17 | F15 | ok | F15 |
| 26 | Veces lo normal / R5 (> 2×) | ok | ok (1 decimal) | F20 | n/a | n/a | ok | ok | n/a | F17, F20 | n/a | n/a | ok |
| 27 | Duración de issue (días rama→merge), banda, «{días} días» | F16 | F16 | F16 | n/a | F16 | F16 (rama sin `create`) | ok | F16 (varias PRs) | ok | ok | n/a | ok |
| 28 | Horas en Redmine frente a estimadas (por issue) | F27 | ok | n/a | n/a | ok | ok | ok | n/a | F17 | ok | n/a | ok |
| 29 | Sesión y turno | ok | n/a | n/a | n/a | n/a | ok (sin `initiator` no hay turnos) | ok | ok | ok | F21 | n/a | F5 |
| 30 | % de contexto y límite efectivo | ok | ok | F20 | n/a | n/a | ok (sin límite no hay %) | F24 | n/a | F19 | n/a | n/a | F24, F25 |
| 31 | Sesión con contexto alto (≥ 3 llamadas > 70 %) | ok | n/a | n/a | n/a | n/a | ok | ok | n/a | F19 | F21 | n/a | F24 |
| 32 | R1 contexto alto (hecho, pico, peso, duración) | ok | ok | F16, F20 | n/a | F21 | ok | ok | n/a | F20, F21 | F21 | n/a | F24 |
| 33 | R2 muchas compactaciones / H4 | ok | n/a | n/a | n/a | ok | ok | ok | n/a | F22 | F21 | n/a | ok |
| 34 | R3 esfuerzo alto en turnos cortos | ok | n/a | F20 | n/a | ok | ok | ok | n/a | F23 | F23 | n/a | ok |
| 35 | R4 caché baja | ok | n/a | F20 | n/a | n/a | ok | ok | n/a | F17 (contexto 0) | F21 | n/a | ok |
| 36 | Peso en el coste y selección de una nota por issue | ok (% entero) | ok | F20 | n/a | n/a | n/a | n/a | n/a | F20, F21, F22 | F21 | n/a | ok |
| 37 | Hallazgos H1–H4 (ratio de medianas, efecto) | ok | — | F20 | n/a | ok | ok | ok | n/a | F17 | F30 | n/a | ok |
| 38 | Trazo típico (más cerca de la mediana; empate → más reciente) | ok | n/a | n/a | n/a | n/a | n/a | n/a | n/a | ok | n/a | n/a | ok |
| 39 | Equipo: variaciones ≥ 25 %, reaperturas/CI ≥ 10 %, por persona > 1,25× | ok | n/a | F20 | n/a | ok | ok | ok | n/a | F17 | F30 | n/a | ok |
| 40 | IA por hora, media del área, P1 variación, P2 concentración | ok (€/h) | — | F20 | ok | ok | ok (horas no disponibles) | ok | ok (por id Redmine) | F17, F18 | F30 | ok | ok |
| 41 | Coste por PR y su ventana (rama creada → merge/cierre, issues de cierre) | ok | ok | F6 | ok | ok | ok (sin `create` → creación PR) | ok | F26 | F26 | n/a | — | ok |
| 42 | Ramas de integración (deducidas) | n/a | n/a | n/a | n/a | n/a | ok | ok (recalcula PRs) | n/a | ok | n/a | n/a | ok (cambia con PRs nuevas, aceptado) |
| 43 | Estados de dispositivo (48 h), barrido atrasado (15 min / 1 h) | ok | ok | n/a | n/a | ok | ok | n/a | n/a | ok (49 h / 20 min en tests) | n/a | n/a | ok |
| 44 | Umbrales del CLI (20 % de ≥ 20, 24 h, `occurredAt` ±1 h / ≥ 2024) | ok | ok | n/a | n/a | ok | n/a | ok | n/a | ok | n/a | n/a | ok |
| 45 | Validación mensual de unidades (< 5 %) | ok | n/a | n/a | n/a | F29 | n/a | n/a | n/a | n/a | F29 | n/a | n/a |
| 46 | Calendario: 1.976 h/año, 2.º laborable de enero 2026 = 5 | ok | ok | n/a | n/a | ok | n/a | n/a | n/a | ok | ok | n/a | ok (test contra RRHH) |

## Cifras con el mismo concepto en varios documentos (registro `numbers`)

Revisadas todas las repeticiones del registro: 0,01 $/crédito, 70 %, 3 llamadas, 10 issues, 6 meses, 48 h, 30 min / 15 min / 0,25 h, 8,5 h / 7 h, 5 min, 15 min (debounce y barrido), 20 % / 20 registros / 24 h, 25 % / 10 % / 30 % / 50 %, 30 días de retención. Los valores coinciden; las divergencias encontradas son de **definición**, no de valor: `> 70 %` frente a `≥ 70 %` (F19), «3 por issue y semana» aplicado a H4 (F22) y la fórmula de ajustes de D55 frente a 06 (F9). Las cifras de tests (25 %, 49 h, 20 min, 9 issues, 2 llamadas) son casos por encima/debajo del umbral, no contradicciones.

## Hallazgos (resumen; detalle en la salida estructurada)

- F1 `eventId`: serialización del hash no definida.
- F2 `output` frente a `reasoning`: exclusión no definida en el contrato (doble conteo en `tokensCost`).
- F3 `tokens.speed` (06) frente a `speed` en la raíz del evento (03).
- F4 Qué «medidas» sustituye un `parserRev` mayor (¿`occurredAt`, contexto, modelo?) y efecto en `period`.
- F5 Subagentes en la sesión padre sin campo de sesión padre en el contrato.
- F6 Redondeo del dinero no definido (por evento o por agregado).
- F7 `context_over_200k`/`tiers`: qué tokens cuentan como «prompt» y a qué tokens se aplica.
- F8 FX del día aún no publicado, sin revaloración al llegar; fecha (zona) de `priceAt`/`unitPriceAt`.
- F9 Ajustes de meses anteriores: deriva del catálogo, granularidad, fórmula de D55 sin el tercer término, recierre.
- F10 Horas sugeridas: ventanas que cruzan medianoche, mínimo por línea frente a tope del día, método de redondeo.
- F11 Aviso de jornada: lo «ya imputado» incluye las entradas `[Forge]`; «Te faltan» sin regla.
- F12 Cuenta atrás de cierre: días naturales o laborables; días 1–2 del mes siguiente; qué mes.
- F13 Previsión lineal sin fórmula.
- F14 `week` de Tu trabajo frente al mes de «Tu gasto»; formato de semana en cambio de año.
- F15 «Últimos 6 meses cerrados» y «tras el despliegue de Forge» sin fecha definida.
- F16 «Días» de duración (issue, sesión, PR) sin definición ni redondeo.
- F17 Divisiones por cero (mediana 0, horas 0, periodo anterior 0, precio por crédito 0, contexto 0).
- F18 «Media del área» de IA por hora: media de cocientes o cociente de totales.
- F19 Umbral de contexto: `> 70 %` frente a `≥ 70 %`.
- F20 Umbral sobre valor exacto frente a cifra redondeada mostrada.
- F21 Sesión que cruza issues o semanas: qué llamadas cuentan y peso > 100 %.
- F22 Umbral «3 por issue y semana» usado en H4 (sin semana); peso de R2 indefinido.
- F23 R3: cuándo un turno es de esfuerzo alto y su ámbito.
- F24 «Último `contextLimit` visto»: no reproducible y orden indefinido.
- F25 Claude Code: % del servidor (models.dev) frente al de la statusline (ventana real).
- F26 Coste por PR: dos PRs con la misma rama head se solapan; PR reabierta.
- F27 «Horas en Redmine» de una issue usa las horas de su tarea; horas Forge por issue sin derivación.
- F28 Outbox del CLI solo borra con `accepted`.
- F29 Validación < 5 % frente a meses del vendor en UTC.
- F30 Filtros «último mes / 3 meses / 6 meses»: ¿incluyen el mes abierto?
