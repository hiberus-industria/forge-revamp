# P2 · Máquinas de estados

Pasada P2 del método (`docs/review/audit-method.md`). Para cada columna `status`/`state` o flujo con estados implícitos: estados, transiciones (disparador, actor, efecto, camino de error, auditoría) y huecos. «—» = no definido en los docs. Los huecos numerados (H-n) se corresponden con los hallazgos devueltos.

Ficheros leídos: `07-data-model.md` (entero), `03-domain.md` (entero), `05-attribution.md` (entero), `06-valuation.md` (entero), `08-cli.md` (entero), `09-api-spa.md` (entero), `04-acl.md` (§ principios, § harnesses, § cambios de formato, § Redmine, § GitHub, § precios), `11-insights.md` (§ 7–10), `decisions.md` (D5, D18, D21, D29, D50, D55, D56, D58, D62, D63, D67, D70, D71, D75, D80, D86, D96, D99, D100, D102–D105, D108), `phase-1/2/3.md`, `progress.md` (Dudas abiertas), `10-cross-cutting.md` (grep), `visual-direction.md` (grep), prototipo `Catalog`, `Health`, `Settings`, `PeriodClose`, `Main` (grep de textos).

Inventario de máquinas (20): periodo, día de «Horas» (`daily_timesheets` + `confirmed_days` + `frozen_at`), línea de «Horas», imputación (`attributions`), asignación manual, contexto activo, export de horas (`time_entry_exports`), valoración (implícita), alias de modelo, recolector (`collector_state`), cola local (`outbox`/`dead_letter`), petición de relectura, dispositivo (registro + estados derivados), persona, credencial Redmine, cliente/proyecto (archivo) y candidato de Redmine, partida (`charge_codes.status`), vínculo issue → partida (`charge_code_error`), work item (`state`/`state_reason`), change request (`state`) y su comentario, barrido (`sweep_runs`), primeros pasos.

---

## 1. Periodo (`valuation.periods.status open|closed`, 07:128)

| Estado \ evento | `POST /periods/{p}/close` (manager) | `POST /periods/{p}/reopen {reason}` (manager) | Uso tardío / `parserRev` mayor | Cambio de precio/alias/vínculo |
|---|---|---|---|---|
| (sin fila) = abierto nunca cerrado | ¿crea fila? — (H-21) | error (no cerrado) — código no definido | entra directo | revalora/recalcula |
| `open` (nunca cerrado) | guarda: 0 alias sin decidir, 0 sin valorar (06:72); días sin confirmar requieren confirmación explícita (contradicción H-3) → snapshot v1, `closed`; auditado (10:15). Orden de meses y mes en curso: — (H-21) | — | entra directo | sí |
| `closed` | ¿idempotente / 409? — (H-21) | solo el último cerrado (06:75), motivo obligatorio, auditado → `open` | se imputa y valora, no toca snapshot; ajuste en el siguiente cierre (06:74) | no altera snapshot |
| `open` (reabierto, `snapshot_version ≥ 1`) | snapshot versión +1 (06:75) | — | entra directo | sí |

Carreras: cierre mientras el barrido valora o llega ingesta del mes (H-13). Días del mes cerrado sin confirmar: transición no definida (H-4).

## 2. Día de «Horas» (`daily_timesheets.status open|confirmed` 07:144; `confirmed_days` 07:118; `attributions.frozen_at` 07:112)

Tres representaciones del mismo estado en dos módulos (H-5).

| Estado \ evento | confirm (persona) | reopen (persona) | assign / PATCH línea | uso nuevo llega | recompute/resolve | cierre de periodo |
|---|---|---|---|---|---|---|
| sin uso | n/a | n/a | n/a | → `open` | — | sin efecto |
| `open` con «Sin tarea» | rechazado (05:78) | n/a | permitido | se añade | sí | no bloquea; queda «Sin imputar» (D50) |
| `open` sin pendientes | → `confirmed`: fija horas, congela, export (05:78); sin clave → export pendiente | n/a | permitido | — | sí | queda sin confirmar |
| `confirmed` | ¿re-confirmar? (09:13 no lo dice) | solo con mes abierto → `open`, descongela y recalcula (05:79); ¿minutos editados? — (H-6) | no definido (H-6) | se imputa «con normalidad», no congelado, puede quedar «Sin tarea» en un día confirmado (H-6) | salta congelados; los nuevos no lo están (H-6) | se mantiene |
| cualquiera, mes `closed` | no definido (H-4) | prohibido (05:79) | no definido (H-4) | — | — | — |

Carreras: confirm frente a `attribution.recompute`/`resolve` en curso (H-14); reopen/reconfirm con export en vuelo (H-2).

## 3. Export de horas a Redmine (`time_entry_exports.status pending|sent|failed|deleted`, 07:149)

| Estado \ evento | confirm | envío OK | envío falla con respuesta | envío sin respuesta | reopen + reconfirm (línea sigue) | reconfirm (línea desaparece) | clave añadida después | 401/404 en Redmine |
|---|---|---|---|---|---|---|---|---|
| (sin fila) | → `pending` | — | — | — | — | — | — | — |
| `pending` | — | → `sent` + `external_id` | → `failed`? | reconciliación por `[Forge]` (04:345) | — | — | no hay disparador (H-1) | — (H-1) |
| `sent` | — | — | — | — | `PUT` → ¿`pending`→`sent`? | `DELETE` → `deleted` | — | entrada borrada a mano en Redmine → — (H-1) |
| `failed` | — | — | reintentos: número, plazo y salida no definidos; Salud lo muestra (prototipo Health) | — | — | — | — | — |
| `deleted` | línea vuelve: ¿misma fila (UNIQUE) → `pending`? — | — | — | — | — | — | — | — |

La UI del día solo tiene «Confirmado y enviado a Redmine» (prototipo Main): no hay estado visible para `pending`/`failed` (H-1). Job emitido en «confirmar/reabrir» (03:138) frente a «al reconfirmar» (05:79, 09:13) (H-1).

## 4. Imputación (`attributions.status resolved|unresolved`, `frozen_at`, `version`, 07:108)

| Estado \ evento | `attribution.resolve` (barrido) | `attribution.recompute` | confirmDay | reopenDay | partida se cierra / proyecto archivado / issue borrada |
|---|---|---|---|---|---|
| (sin fila) | → resolved/unresolved, v1 | n/a | ¿congela? (usos sin fila) | — | — |
| `unresolved` | — | → resolved si aparece vínculo (solo periodos abiertos, no congelados) | → congelado (no debería: confirm exige 0 sin tarea, salvo usos nuevos, H-6) | — | — |
| `resolved` | — | recalcula, `version+1` | `frozen_at` | — | no definido (H-10, H-12) |
| congelado | se salta (05:33) | se salta | — | `frozen_at = null` y recalcula | no definido |

Carrera recompute ↔ confirmDay (H-14). «Imputación vigente» (03:131) sin definición operativa de qué invalida una fila.

## 5. Asignación manual (`manual_assignments`) y contexto activo (`active_contexts`)

| Máquina | Crear | Cambiar | Deshacer | Destino inválido después | Huecos |
|---|---|---|---|---|---|
| Asignación manual | `POST …/assign` (persona) | nuevo `assign` (upsert por `usage_event_id`) | sin endpoint | partida cerrada → — | asignar en día confirmado o mes cerrado: — (H-6, H-4) |
| Contexto activo | `POST /me/active-context` / `forge use` | — | `DELETE` / `--clear`, `--until` | — | solapes, ámbito `device_id`, qué cierra el anterior (H-11) |

## 6. Valoración (implícita: sin valorar · valorada vN · pendiente con motivo)

| Estado \ evento | `valuation.value` | alias decidido | precio / precio por crédito nuevo | cambio de `channel_mappings` (migración, D96) | FX del día aún no publicado |
|---|---|---|---|---|---|
| sin valorar | → valorada si hay alias, precio y FX; si no, pendiente «con motivo» (lista de motivos no definida, H-15) | — | — | — | — (H-15) |
| valorada | — | revalora (periodos abiertos) | revalora abiertos | sin emisor del job; `usage_events.subscription_id` se fija en la ingesta (H-9) | — |
| valorada, periodo cerrado | no cambia snapshot | — | — | — | — |

## 7. Alias de modelo (`model_aliases.status auto|confirmed|pending|unpriced`, 07:95)

| Estado \ evento | ingesta de `model.raw` nuevo | `PATCH /model-aliases/{id}` (manager) | models.dev publica el modelo / precio | Auditoría |
|---|---|---|---|---|
| (sin fila) | → `auto` si coincide; `pending` si ambiguo (phase-2:11) | — | — | — |
| `pending` | — | → `confirmed` (modelo) o `unpriced` | ¿pasa solo a `auto`? — | ¿«catálogo»? (10:15) |
| `auto` | — | ¿→ `confirmed`/otro modelo? — | ¿se reevalúa? — | — |
| `confirmed` | — | — | — | — |
| `unpriced` | — | → `confirmed` (D103 «se asigna el modelo») | — | — |

Huecos: `GET` solo filtra `pending` (09:16), sin forma de listar `unpriced`/`auto` para cambiarlos; efecto de `unpriced` en suscripción de créditos sin créditos reportados; «sin decidir» global frente a por periodo (H-7, H-8).

## 8. Recolector (`collector_state`: `ok|untested|paused`, 08:53; D104)

| Estado \ evento | `ErrFormat` / > 20 % malformados (≥ 20) | 24 h actividad sin datos | versión > rango | versión < rango | reintento (arranque, cada hora) lee bien | `forge resync` / petición | harness desinstalado |
|---|---|---|---|---|---|---|---|
| `ok` | → `paused`, cursor quieto | → `paused` | → `untested` | `ok` + aviso doctor | — | reinicia cursor | — |
| `untested` | → `paused` | → `paused` | — | — | — | reinicia cursor | — |
| `paused` | sigue | sigue | — | — | → `ok`/`untested` (para «sin datos», con el primer evento, 04:60) | «no lo necesita» (08:19) pero puede llegar petición: — | — |

Se informa en heartbeat; no se audita (no aplica). Bien definida salvo interacción con relectura (H-17).

## 9. Cola local (`outbox`, `dead_letter`, 08:32)

| Estado \ evento | 2xx `accepted`/`duplicated`/`superseded` | `rejected[]` | 5xx / red | 401 | 403 (dispositivo revocado o ajeno) | 413 / 400 de lote |
|---|---|---|---|---|---|---|
| `outbox` | borrar | → `dead_letter` + contador | backoff ≤ 15 min | ¿refresh? — | — (H-16) | — |
| `dead_letter` | sin salida: ni reintento tras actualizar el CLI ni purga (H-16) | | | | | |

## 10. Petición de relectura (`resync_requests`, `resync_request_devices.delivered_at|done_at`, 07:20-25)

| Estado \ evento | heartbeat del dispositivo | daemon ejecuta | heartbeat siguiente confirma | dispositivo nunca vuelve / revocado | CLI < `minCliVersion` de la petición | falla la relectura |
|---|---|---|---|---|---|---|
| creada (fila por dispositivo) | → entregada (`delivered_at`) | — | — | queda pendiente sin fin (H-17) | 08:34 se actualiza y la ejecuta frente a 11:173 «no recibe relecturas» (H-18) | — |
| entregada | se vuelve a enviar (pendientes = `done_at` nulo); dedupe local sin tabla en `state.db` (H-17) | — | → hecha | — | — | — (H-17) |
| hecha | — | — | — | — | — | — |

Dispositivos registrados después de crear la petición: fuera. Cancelar o caducar: no definido.

## 11. Dispositivo (`devices.revoked_at`; estados derivados de 11-insights § 7)

| Estado | Entrada | Salida | Huecos |
|---|---|---|---|
| registrado | `POST /devices` (login) | revocar | reinstalación con `--purge` crea otro; el viejo queda (H-19) |
| revocado | `DELETE /me/devices/{id}` (persona; auditado 10:15) | ninguna | reacción del daemon a 403 (H-16); manager no puede revocar (H-19) |
| Sin conexión (derivado) | sin heartbeat > 48 h | heartbeat | WSL se para tras 30 min (08:63) y portátiles en fin de semana (> 48 h) entran en rojo (H-20); sin salida si el dispositivo ya no existe (H-19) |
| Sin uso / pausa / no probada / Forge antiguo / VS Code / descartados | heartbeat | heartbeat | — |

## 12. Persona (`persons.deactivated_at`, 07:12)

Alta automática al primer login. `deactivated_at`: sin disparador, actor ni efecto en ningún doc (H-19).

## 13. Credencial Redmine (`credentials`, 07:26)

| Estado \ evento | `PUT /me/credentials/redmine` | «Quitar» (visual-direction:255) | 401 en sync/export | cambio a clave de otro usuario Redmine | rotación `key_version` |
|---|---|---|---|---|---|
| sin clave | valida → válida | n/a | n/a | n/a | n/a |
| válida | sustituye | sin endpoint (H-12) | estado «inválida» no existe; contador de Ajustes solo cuenta «falta» (H-12) | `redmine_user_id` cambia; reconciliación por `user_id=me` ya no ve las entradas antiguas (H-12) | 10:10 |

## 14. Cliente / proyecto / candidato de Redmine

| Máquina | Estados | Transiciones definidas | Huecos |
|---|---|---|---|
| Cliente (`clients.archived_at`) | activo, archivado | alta, renombrar, archivar (sin proyectos, no interno), recuperar (D86) | «sin proyectos» con `projects.archived_at` existente pero sin flujo para archivar proyectos (H-10) |
| Proyecto (`projects.archived_at`) | activo, archivado | alta desde candidato (elige cliente) | archivar/recuperar proyecto, proyecto cerrado/archivado en Redmine: no definidos (H-10) |
| Candidato Redmine | candidato, dado de alta | candidato → proyecto (phase-2:38) | sin estado «descartado»: el contador de Catálogo no baja si un proyecto visible no es del área (H-10) |

## 15. Partida (`charge_codes.status open|closed`) y vínculo issue → partida (`work_items.charge_code_error`)

| Estado \ evento | sync Redmine: tarea se cierra | se reabre | campo «Redmine» cambia | proyecto se da de alta | tarea borrada/movida en Redmine |
|---|---|---|---|---|---|
| partida `open` vinculada | → `closed`; ¿se desvincula de las issues, sigue recibiendo imputación y exportando horas? (H-12b/H-10) | — | recompute | — | — |
| `charge_code_error = unknown_project` | — | — | revalida | ¿revalida y enlaza? — (H-10) | — |
| `charge_code_error = closed` | — | ¿se limpia? — | revalida | — | — |

## 16. Work item (`state`, `state_reason`, `reopened_count`, `closed_at`) y change request (`state` sin enumerar, 07:47)

| Máquina | Estados | Huecos |
|---|---|---|
| Work item | abierta, cerrada (completed/not_planned/duplicate), reabierta | issue borrada o transferida: sin transición (H-22) |
| Change request | `state` sin valores; borrador → lista (`ready_at`) → merge/cierre | PR reabierta tras cerrar: ventana de coste y comentario final (H-22) |
| Comentario de PR (`cost_comment_id`) | sin comentario → publicado → final al merge | comentario borrado a mano: upsert por marcador lo recrea (cubierto) |

## 17. Barrido (`sweep_runs`, 07:113/134)

Estados derivados: en curso (`last_started_at > last_finished_at`), bien, con error, atrasado (15 min / 1 h, 11-insights § 7). Huecos: ejecución concurrente (ingesta + cron) y su exclusión no se dicen más allá de «deduplicado» (H-14).

## 18. Primeros pasos

Pasos: qué recoge, instalar (heartbeat), clave (posponible), tu mes (recuperación). Sin persistencia del estado ni señal de fin de la recuperación (H-23).
