# Hallazgos confirmados · detalle (generado por tools/doc-audit/report.py)

161 confirmados de 196 brutos · 24 duplicados · 11 refutados.

## S1 · contrato / datos en campo

### F002 · Evolución aditiva del contrato frente a validación Zod estricta: un CLI nuevo contra un servidor viejo pierde eventos
`docs/architecture/02-architecture.md:118` · P7 · contradiccion · **decidir** · Contrato UsageEvent v1 / compatibilidad CLI-servidor

- **Evidencia:** 02-architecture.md:118 «El contrato `usage-event.v1` solo admite cambios **aditivos**; un cambio incompatible crea `v2` y el servidor acepta ambos»; 10-cross-cutting.md:13 «Validación Zod de todo payload»; 08-cli.md:32 «Los `rejected` pasan a `dead_letter`»; 10-cross-cutting.md:75 «Validación de fixtures Go contra `usage-event.v1.schema.json` en CI | El CLI nunca emite algo que el servidor rechace». No se dice si el schema/Zod ignora campos desconocidos (additionalProperties) ni el orden de despliegue servidor/CLI (tags `cli-v*` y `server-v*` independientes, 08-cli.md:102, 10:62).
- **Impacto:** Un CLI con un campo nuevo (como pasó con `contextLimit`, D107) publicado antes que el servidor que lo entiende: si el Zod es estricto, todo el lote se rechaza y va a `dead_letter`, sin reenvío; el test de CI valida contra el schema del repo, no contra el servidor desplegado.
- **Propuesta:** Fijar en 03/10: el servidor ignora campos desconocidos del contrato (passthrough/strip, nunca strict) y el schema no usa additionalProperties:false en v1; regla de despliegue «servidor antes que CLI»; el CLI solo emite campos nuevos si `GET /cli/versions` o el heartbeat anuncian soporte.
- **Verificación:** 04-acl.md:10 («campos nuevos se ignoran») solo trata de cómo leen los recolectores las fuentes locales, no de cómo valida el servidor. Ningún doc dice si usage-event.v1 o Zod admiten propiedades desconocidas (additionalProperties), ni en qué orden se despliegan cli-v* y server-v*. Un CLI que añade un campo opcional podría enviar a dead_letter con un servidor viejo.

### F007 · La serialización del hash de eventId no está definida
`docs/architecture/03-domain.md:89` · P6 · ambiguedad · **corregir-doc** · eventId

- **Evidencia:** 03-domain.md:89 "eventId": "sha256:…", // hash(tool, sourceKey) — determinista; 04-acl.md:152 `eventId = hash("copilot_cli", session_id, id)`; 04-acl.md:211 `hash("copilot_vscode", traceId, spanId)`. Busqué 'separador', 'concaten', 'encoding', 'serializ' en docs/: sin resultados.
- **Impacto:** Si no se fija cómo se concatenan las partes (separador, codificación, formato de los enteros), dos versiones del CLI pueden calcular eventId distintos para la misma llamada; con resync o un cambio de implementación se duplican todos los eventos ya recogidos, y además hash("a","bc") = hash("ab","c") con una concatenación ingenua.
- **Propuesta:** Fijar en el contrato: sha256 sobre UTF-8 de las partes unidas con un separador que no aparece en ellas (p. ej. \x1f), enteros en decimal, salida 'sha256:' + hex en minúsculas; y un test de vectores fijos en el CLI.
- **Verificación:** No se define en ningún doc cómo se serializa la entrada del hash (separador, codificación, formato de 'sha256:' hex/base64). Un cambio entre versiones del CLI rompería la deduplicación de reingestas. Buscados separador, concaten, serializ, hex: sin resultados relevantes.

### F009 · El contrato define que input excluye la caché, pero no dice si output incluye reasoning
`docs/architecture/03-domain.md:118` · P6 · omision · **corregir-doc** · TokenUsage.output/reasoning

- **Evidencia:** 03-domain.md:118 «Semántica de tokens: input = tokens de entrada no cacheados…» (nada sobre output/reasoning); 04-acl.md:282 opencode «$.tokens.output (sin reasoning)»; 04-acl.md:150 Copilot CLI mapea output_tokens y reasoning_tokens sin decir si son disjuntos; 06-valuation.md:48 tokensCost suma output y reasoning.
- **Impacto:** Si alguna fuente (p. ej. Copilot CLI, convención OpenAI) cuenta el razonamiento dentro de output, tokensCost cobra el razonamiento dos veces en la tarifa API y en los créditos calculados; los datos ya enviados quedarían mal sin parserRev.
- **Propuesta:** Añadir a la semántica del contrato: output excluye reasoning; cada ACL que reciba output inclusivo resta reasoning antes de emitir (como con la caché), con comprobación de sentido output ≥ 0.
- **Verificación:** 03:118 solo define input. 04:282 (opencode, output sin reasoning) y 04:150 (Copilot CLI, output_tokens y reasoning_tokens; en APIs tipo OpenAI output suele incluir reasoning) no fijan si son disjuntos. 06:48 suma output y reasoning, lo que puede contar dos veces en la tarifa API.

### F020 · El contrato no lleva la sesión padre: los subagentes de opencode (y quizá VS Code) no pueden contarse en la sesión padre
`docs/architecture/04-acl.md:287` · P3 · omision · **decidir** · UsageEvent.session (subagentes)

- **Evidencia:** 11-insights.md:36 «Sesión | Las llamadas con el mismo `sessionId` del harness. Los subagentes cuentan en la sesión padre»; 04-acl.md:287 «`session_message.session_id` | `session.externalId`» y 04-acl.md:288 «sesión con `parent_id` → `subagent`» (la hija tiene otro session_id); 03-domain.md:94 «"session": { "externalId": "8f1c…", "title": null }» sin campo de padre. Buscado: parentSession, parent_id, parentExternalId en 03/04/07: solo aparece en la lectura de opencode, no en el contrato.
- **Impacto:** mv_session_stats cuenta cada subagente de opencode como sesión propia: % de coste en subagentes por sesión, sesiones con contexto alto, recuentos de sesiones y duración salen mal; corregirlo después exige cambiar el contrato y releer datos de campo.
- **Propuesta:** Añadir al contrato `session.parentExternalId` opcional (aditivo) rellenado por opencode (`parent_id`) y VS Code (`parent_chat_session_id`), y que mv_session_stats agrupe por la sesión raíz.
- **Verificación:** 11-insights:36 cuenta los subagentes en la sesión padre. En opencode la sesión hija tiene otro session_id (04:287-288) y en VS Code las auxiliares llevan parent_chat_session_id (04:190). El contrato (03:94) no lleva sesión padre y 07:66 sessions no la guarda. Solo está resuelto de forma implícita para Claude Code y Copilot CLI (mismo sessionId).

### F126 · «Los subagentes cuentan en la sesión padre» pero el contrato no lleva la sesión padre
`docs/architecture/11-insights.md:36` · P6 · omision · **decidir** · Sesión / subagentes

- **Evidencia:** 11-insights.md:36 «Los subagentes cuentan en la sesión padre»; 03-domain.md:94 `"session": { "externalId": "8f1c…", "title": null }`; 04-acl.md:287 opencode `session_message.session_id` → externalId y subagente = sesión con `parent_id`; 04-acl.md:212 VS Code usa `copilot_chat.parent_chat_session_id` solo para initiator. Busqué 'parentSession', 'parent_id' en 03/07: sin campo.
- **Impacto:** En opencode y VS Code las llamadas de subagentes llegan con su propia sesión: mv_session_stats cuenta sesiones de más, el % de coste en subagentes por sesión sale 0 y R1/R4 evalúan sesiones partidas. Arreglarlo después exige cambiar el contrato y releer.
- **Propuesta:** Añadir `session.parentExternalId` opcional al contrato (rellenado por opencode y VS Code; Claude Code y Copilot CLI ya comparten sessionId) y agrupar por la raíz en mv_session_stats.
- **Verificación:** En opencode, session.externalId = session_message.session_id de la sesión hija (04:287). El contrato no lleva la sesión padre (03:94-108) y nada mapea la hija a la raíz, así que «los subagentes cuentan en la sesión padre» (11:36) no se puede cumplir con lo que se envía.

### F132 · 11 §2 da los turnos de Copilot CLI y opencode como fiables; la investigación los marca aproximados
`docs/architecture/11-insights.md:57` · P3 · contradiccion · **decidir** · initiator = user (turnos)

- **Evidencia:** 11-insights.md:57 «Turnos (`initiator = user`) | … | ✅ desde 2026-07-23 | ✅ | ✅»; research/telemetry-feasibility.md:29 «Turnos de la persona | ✅ (no documentado) | ⚠️ aproximado | ✅ | ⚠️ (hay filas `user` no humanas)»; research:210 «Hay filas `user` de subagentes, de objetivos (`goal`), automatizaciones y mantenimiento de memoria»; 04-acl.md:288 solo excluye «Las filas `user` de sesiones hijas».
- **Impacto:** El recolector de opencode marcará `initiator = user` tras filas `goal`/automatización de sesiones raíz y Copilot CLI hereda un 13 % de discrepancia (197/227): turnos, R3 y la medida «Turnos de la persona» quedan inflados en datos ya enviados.
- **Propuesta:** Definir en 04 qué filas `user` de opencode son humanas (lista blanca de tipos) o marcar turnos de opencode/Copilot CLI como ⚠️ en 11 §2 y excluirlos de comparaciones hasta verificarlo en P1.4/P1.5.
- **Verificación:** La investigación marca ⚠️ en Copilot CLI y opencode (research:29) e indica que en opencode hay filas user de objetivos, automatizaciones y memoria en sesiones raíz (research:210). 04:288 solo excluye las de sesiones hijas y 11:57 da ✅ en ambas: el recolector enviaría turnos falsos.

## S2 · esquema BD

### F005 · No se define qué «medidas» sustituye un parserRev mayor ni qué pasa si cambia occurredAt
`docs/architecture/03-domain.md:69` · P6 · ambiguedad · **decidir** · parserRev / medidas

- **Evidencia:** 03-domain.md:69 «mismo eventId con parserRev mayor sustituye las medidas»; 07-data-model.md:80 `measures_replaced_at`; D56 (decisions.md:126) «se sustituyen las medidas». Busqué 'medidas' en 03–10: no hay lista de campos.
- **Impacto:** Si una corrección del recolector cambia occurredAt, contexto (repo/rama), modelo o initiator, no se sabe si se actualizan; si occurredAt cambia de mes, `period` y el ajuste del mes cerrado quedan indefinidos y la imputación por rama podría cambiar en un día confirmado.
- **Propuesta:** Enumerar los campos sustituibles (tokens, reported, speed, durationMs, initiator, effort, contextLimit, model) y declarar inmutables occurredAt/period, deviceId y context; si cambian, el evento se rechaza y se cuenta.
- **Verificación:** 03:69, D56 y 07:80 dicen «se sustituyen las medidas» sin listar las columnas (¿tokens, reported, model_raw, occurred_at/period, contexto, initiator?). Si cambia occurredAt podría cambiar el periodo, y nada lo trata.

### F011 · Cambiar un canal no tiene disparador de revaloración y la suscripción ya está guardada en el evento
`docs/architecture/03-domain.md:133` · P2 · omision · **decidir** · Valoración tras cambiar channel_mappings

- **Evidencia:** decisions.md:193 D96 «para poder corregir una asignación y revalorar los meses abiertos sin reescribir eventos»; 07-data-model.md:71 «subscription_id NULL» en usage_events; 03-domain.md:133 emisores de valuation.value: «usage ... / pricing (alias confirmado, precio nuevo, precio por unidad nuevo)», sin channel_mappings.
- **Impacto:** Tras la migración que corrige un canal, los usos siguen con la suscripción vieja (columna del evento) y nada los revalora.
- **Propuesta:** Quitar subscription_id de usage_events y resolverlo al valorar, o que la migración de canales actualice subscription_id de los periodos abiertos y despierte valuation.value; documentarlo en 03 y 07.
- **Verificación:** D96 promete corregir el canal y revalorar los meses abiertos, pero 03:133 no incluye un cambio de channel_mappings entre los emisores de valuation.value, y 07:71 guarda subscription_id en el evento inmutable. Ninguna regla lo recalcula. Se solapa en parte con F066.

### F015 · Repo renombrado o transferido, issue transferida o borrada y rama renombrada rompen la imputación
`docs/architecture/04-acl.md:48` · P7 · omision · **decidir** · Repository / WorkItem / ramas

- **Evidencia:** 04-acl.md:48 «**Repo canónico** desde `origin`: `host/owner/name`» (del remoto local); 07-data-model.md:35 `repositories(id, canonical UNIQUE …)` sin alias; 04-acl.md:353 `ExternalRef(github, issue, owner/repo#n)`; 07:45 `work_item_branches(… branch …)` por nombre. Busqué «transfer», «renombr|rename» y «borrad» en 04/05/07: nada sobre repos, issues o ramas.
- **Impacto:** Tras renombrar o transferir un repo, los clones locales siguen con el `origin` antiguo (GitHub redirige), así que `ctx_repo` no casa con el canónico nuevo y todo el uso de rama pasa a «Sin tarea». Una issue transferida cambia de `owner/repo#n` y pierde su coste; una borrada deja usos con `work_item_id` huérfano; una rama renombrada en GitHub no casa con la del reflog.
- **Propuesta:** Guardar el id estable de GitHub (node_id) del repo y de la issue en `external_refs` y aliases de nombre en `repositories` (webhooks `repository.renamed/transferred`, `issues.transferred/deleted`); resolver `ctx_repo` por alias; issue borrada → el work item se conserva marcado como borrado.
- **Verificación:** 07:35 repositories.canonical sin id estable ni alias. 04:349 no se suscribe al webhook repository (renamed/transferred) ni a issues.transferred/deleted. work_item_branches va por nombre. Buscados renombr, transfer, rename, node_id: nada sobre GitHub.

### F023 · Tareas borradas o movidas y miembros dados de baja en Redmine no tienen tratamiento
`docs/architecture/04-acl.md:338` · P1 · omision · **decidir** · charge_codes / project_members

- **Evidencia:** 07:38 `charge_codes(… status /*open|closed*/ …)` sin `deleted_at` ni `synced_at`; 07:36 `project_members(… synced_at)` sin baja. Contraste: 04:340 `project_time_entries` «entradas desaparecidas → deleted_at». Buscado: borrad, movid, deleted en charge_codes: nada.
- **Impacto:** Una tarea borrada sigue en el selector de «Horas» y en `GET /charge-codes`; una tarea movida a otro proyecto mantiene `project_id` viejo e imputa al cliente equivocado; un exmiembro sigue recibiendo sugerencias y su clave puede elegirse para leer horas.
- **Propuesta:** Añadir `charge_codes.deleted_at` y actualizar `project_id` en el sync (periodos abiertos recalculan; cerrados por ajuste); borrar o marcar los miembros que ya no devuelve `memberships.json`.
- **Verificación:** 07:38 charge_codes no tiene deleted_at ni synced_at, y 07:36 project_members no trata las bajas. Solo project_time_entries trata lo desaparecido (04:340). No se trata el borrado ni el movimiento de una tarea, ni la baja de un miembro. Buscados borrad, movid, deleted, archiv: nada.

### F040 · La creación de una rama sin issue ni PR no tiene dónde guardarse
`docs/architecture/05-attribution.md:107` · P1 · omision · **decidir** · ramas (creación)

- **Evidencia:** 05:107 ventana «desde la creación de la rama (webhook `create`; si no se conoce, desde la creación de la PR)»; 07:45 `work_item_branches.created_at` (solo ramas vinculadas) y 07:47 `change_requests.head_branch_created_at` (solo si ya hay PR). Buscado: tabla branches, webhook create en 07: nada.
- **Impacto:** El webhook `create` llega antes de que exista la PR y, sin issue vinculada, se pierde; P3.1 acabará usando siempre la creación de la PR y la ventana saldrá distinta de lo especificado.
- **Propuesta:** Tabla `catalog.branches(repository_id, name, created_at, PK(repository_id, name))` alimentada por `create`, de la que leen work_item_branches y change_requests; o aceptar la creación de la PR como inicio cuando la rama no está vinculada.
- **Verificación:** 05:107 usa la creación de la rama (webhook create), pero solo se guarda en work_item_branches.created_at (ramas vinculadas) o en change_requests.head_branch_created_at (ya hay PR). Una rama sin issue cuya PR llega después pierde la fecha. No hay tabla de ramas.

### F050 · Varias tablas las escribe un módulo distinto del propietario de su esquema
`docs/architecture/07-data-model.md:3` · P1 · contradiccion · **decidir** · propiedad de esquemas

- **Evidencia:** 07:3 «un módulo solo escribe en su esquema». Pero: 07:35 repositories «se crea al aparecer en un work item o en un uso» (uso = módulo usage); 07:50 `cost_comment_id` en catalog.change_requests lo escribe `reporting.prComment` (03:136) cuando 03:52 dice «reporting → todos (solo lectura)»; 07:151 `project_time_entries` está en el esquema timesheets pero lo escribe `catalog.syncRedmine` (D52, decisions:141; phase-2:35); 07:133 `audit_log` está en valuation y 10:15 lo usa para «cambios de precio por unidad, catálogo, revocaciones» y 07:80 para medidas sustituidas (usage); 07:11 `persons.redmine_user_id` y `credentials` (identity) los escribe `integrations/redmine` de P2.3a.
- **Impacto:** dependency-cruiser (P1.2) o fallará o habrá que saltarse la regla; cada paquete decidirá por su cuenta dónde vive la tabla y quién la escribe, y aparecerán dependencias no declaradas.
- **Propuesta:** Mover cada tabla al esquema de su escritor (project_time_entries → catalog; cost_comment_id → tabla propia de reporting, p. ej. reporting.pr_comments; audit_log → shared o un audit_log por módulo) o declarar escrituras vía API pública del propietario (p. ej. catalog.ensureRepository llamado desde usage).
- **Verificación:** 07:3 «un módulo solo escribe en su esquema». Lo contradicen repositories creado desde un uso (07:35), cost_comment_id escrito por reporting (03:136, cuando 03:52 lo hace de solo lectura), project_time_entries (esquema timesheets) escrito por catalog.syncRedmine (phase-2:35) y audit_log en valuation usado por otros (10:15, 07:80). Lo de persons.redmine_user_id es más débil (el adaptador puede llamar a la API de identity).

### F058 · La rama por defecto no tiene escritor ni paquete
`docs/architecture/07-data-model.md:35` · P1 · omision · **corregir-doc** · repositories.default_branch

- **Evidencia:** 07:35 `repositories(id, canonical UNIQUE, default_branch)`; 05:116 rama de integración si «es la rama por defecto del repo (GitHub)». Buscado: default_branch, rama por defecto en fases: nada (P2.3c y P3.1 no la mencionan).
- **Impacto:** La regla 1 de ramas de integración no funciona para repos con rama por defecto distinta de main/master/develop; un repo creado desde la ingesta no tiene GitHub asociado para rellenarla.
- **Propuesta:** P2.3c rellena `default_branch` del payload `repository.default_branch` de cada webhook y en la sync periódica; nulo para repos fuera de la App.
- **Verificación:** 07:35 repositories.default_branch la usa 05:116 (rama de integración), pero ningún paquete (P2.3c, P3.1) ni ninguna ACL de GitHub (04:351-362) la lee ni la escribe.

### F062 · Faltan claves únicas naturales para sincronizaciones idempotentes
`docs/architecture/07-data-model.md:40` · P1 · omision · **corregir-doc** · work_items / change_requests / work_item_branches / change_request_work_items / period_snapshots

- **Evidencia:** 07:40 `work_items(id, repository_id, number, …)` y 07:46 `change_requests(id, repository_id, number, …)` sin UNIQUE; 07:45 `work_item_branches(work_item_id, repository_id, branch, source, created_at)` sin PK; 07:55 `change_request_work_items(change_request_id, work_item_id)` sin PK; 07:129 `period_snapshots` sin clave. 05:43 «issue `repo#n` si existe» busca por (repo, número). Además `source /*linked|name_hint*/` sin escritor definido para name_hint.
- **Impacto:** Un webhook repetido (aceptación de P2.3c) puede duplicar ramas o vínculos PR↔issue, inflando el coste por PR; la idempotencia depende de `external_refs` en una segunda escritura no atómica; un recierre podría mezclar filas de versiones.
- **Propuesta:** UNIQUE(repository_id, number) en work_items y change_requests; PK(work_item_id, repository_id, branch) y PK(change_request_id, work_item_id); UNIQUE(period, snapshot_version, adjusts_period, …) o PK sintética con borrado por versión; quitar `name_hint` si la pista se calcula al resolver.
- **Verificación:** 07:40 y 07:46 no tienen UNIQUE(repository_id, number). 07:45 work_item_branches, 07:55 change_request_work_items y 07:129 period_snapshots no tienen PK. Nada define quién escribe name_hint. Sin estas claves no hay upsert idempotente de los syncs (AGENTS: idempotencia).

### F063 · `reopened_count` incremental no es idempotente ni reconstruible y no hay regla de orden de webhooks
`docs/architecture/07-data-model.md:43` · P5 · omision · **decidir** · GitHub webhooks: orden y duplicados

- **Evidencia:** 07-data-model.md:43 «reopened_count int DEFAULT 0»; 04-acl.md:357 «`issues.reopened` … reaperturas … del `WorkItem`»; phase-2.md:58 «un webhook repetido no duplica» sin mecanismo. Buscado «X-GitHub-Delivery|delivery|orden de webhooks|reenv|redeliver» en docs/: sin resultados.
- **Impacto:** Un webhook `reopened` entregado dos veces (o reenviado a mano) suma dos reaperturas; el sync periódico no puede recalcular el contador desde el estado de la issue. Webhooks fuera de orden (closed/reopened, edited antes de opened) pueden dejar un estado viejo encima de uno nuevo si se aplican tal cual. Webhooks perdidos (servidor caído; GitHub no reintenta solo) dependen de un sync cuya cobertura no está definida.
- **Propuesta:** Deduplicar por `X-GitHub-Delivery`, tratar el webhook solo como disparador de relectura del recurso (último estado por `updated_at`) y derivar reaperturas de los eventos de la timeline (tabla de eventos con id externo) en vez de un contador.
- **Verificación:** 07:43 reopened_count se incrementa con cada webhook, así que no es idempotente ante redeliveries ni reconstruible desde el sync. phase-2:58 exige que un webhook repetido no duplique, pero no da mecanismo (X-GitHub-Delivery). Buscados delivery, redeliver: nada.

### F065 · La PK de los checks no incluye la PR y un SHA puede pertenecer a varias
`docs/architecture/07-data-model.md:53` · P1 · ambiguedad · **corregir-doc** · change_request_checks

- **Evidencia:** 07:53-54 `change_request_checks(change_request_id, head_sha, …, PRIMARY KEY(kind, external_id, attempt))`; 04:360 CI «por SHA de la head (`pull_requests[]` puede llegar vacío)».
- **Impacto:** Si dos PRs abiertas comparten head (misma rama hacia dos bases), el mismo check solo puede guardarse para una y la otra pierde su «CI en rojo».
- **Propuesta:** PK(change_request_id, kind, external_id, attempt), o guardar checks por `(repository_id, head_sha)` sin PR y unir al leer.
- **Verificación:** 07:53-54 PK(kind, external_id, attempt) con change_request_id como atributo. Un check de un SHA compartido por varias PRs (04:360: pull_requests[] puede venir vacío y se casa por SHA) no puede asociarse a más de una.

### F066 · Campos derivados y corregibles guardados en un evento declarado inmutable
`docs/architecture/07-data-model.md:71` · P1 · contradiccion · **decidir** · usage_events.model_id / subscription_id

- **Evidencia:** 03:14 UsageEvent «Inmutable»; 07:71 `subscription_id NULL, provider_raw, model_raw, model_id NULL`; 03:125 el ModelRef lo resuelve pricing con alias «pendientes de confirmar»; progress:56 la suscripción «se resuelve en el servidor para poder corregir y revalorar»; 03:124 channel_mappings «cambia con una migración».
- **Impacto:** Al confirmar un alias (PATCH /model-aliases) o cambiar un channel_mapping, alguien debe reescribir `usage_events` (de usage, desde pricing) o valuation debe ignorar la columna; sin decidir, la valoración usará el modelo/suscripción congelados en la ingesta.
- **Propuesta:** Quitar `model_id` y `subscription_id` de `usage_events` y resolverlos en valuation (guardándolos en `valuations`), o documentar que son caché que usage reescribe al recibir el evento de alias confirmado/mapping cambiado.
- **Verificación:** 03:14 y 03:59 dicen que UsageEvent es inmutable, pero 07:71 guarda subscription_id y model_id, derivados que se corrigen (alias pendientes, 03:125; canal por migración, D96). No se dice si se actualizan en sitio ni dónde se guardan. Se solapa en parte con F011 (subscription_id).

### F067 · Ningún paquete marca los consumos tardíos y el módulo usage no puede consultar si un periodo está cerrado
`docs/architecture/07-data-model.md:81` · P4 · sin-trazar · **decidir** · usage_events.late_for_closed_period

- **Evidencia:** 07-data-model.md:81 «late_for_closed_period bool DEFAULT false»; phase-3.md:33 (P3.3) «ingesta tardía (...) como línea Ajustes de meses anteriores»; usage → identity, pricing (03-domain.md:48), y isClosed está en valuation (03:62); Lee de P3.3 (phase-3.md:31): «07 (§ valuation)», sin § usage. Buscado «late_for_closed_period»: solo en 07
- **Impacto:** El cálculo de ajustes no tiene una marca fiable. Si la marca se pone desde usage, aparece una dependencia prohibida; si nadie la pone, sobra la columna.
- **Propuesta:** Quitar la columna y calcular los ajustes en valuation al cerrar (recalcular el mes cerrado y compararlo con su snapshot, como ya dice 06:74); si se mantiene, que la ponga valuation en su barrido.
- **Verificación:** Citas literales. Ningún documento dice quién pone late_for_closed_period (solo aparece en 07:81), y usage no depende de valuation (03:48). Pero el ajuste no lo necesita: 06:74 lo calcula como (mes recalculado − snapshot − ajustes publicados). La columna queda huérfana o redundante: hay que quitarla o decir quién la escribe.

### F075 · El snapshot no guarda horas, PR ni usos sin precio que el informe de un mes cerrado muestra
`docs/architecture/07-data-model.md:129` · P1 · omision · **decidir** · period_snapshots

- **Evidencia:** 07:129-132 columnas: person, client, project, charge_code, work_item, subscription, model, tool, units, cost_eur, api_cost_eur, events. phase-3:35 Excel «cliente → proyecto → tarea → work item/PR → modelo, horas y €/h IA, y la línea de usos sin precio (D103)»; phase-3:36 «el Excel cuadra con la suma de snapshots»; 07:167 «Periodos cerrados se leen de period_snapshots».
- **Impacto:** El informe de un mes cerrado leería horas de `project_time_entries` en vivo (cambian tras el cierre) y no podría desglosar por PR ni contar usos sin precio: el informe no es reproducible.
- **Propuesta:** Añadir a `period_snapshots` `hours` (o una tabla `period_snapshot_hours` por proyecto/tarea) y `unpriced_events`; decidir si el desglose por PR se quita del informe o se guarda `change_request_id`.
- **Verificación:** Columnas verificadas en 07:129-132: no hay horas, ni PR, ni marca de uso sin precio. Las horas de Redmine (project_time_entries) cambian después del cierre. El alias de un uso sin precio puede asignarse más tarde (D103). Así no se puede reproducir el Excel de un mes cerrado ni cumplir «el Excel cuadra con la suma de snapshots» (phase-3:36).

### F085 · Registrar el dispositivo no es idempotente y su estado está duplicado
`docs/architecture/08-cli.md:10` · P1 · ambiguedad · **decidir** · devices

- **Evidencia:** 08:10 `forge login` hace «registro de dispositivo»; 07:13 `devices(… cli_version, last_seen_at …)` sin identificador de máquina; 07:15 `device_status(device_id, at, cli_version, …)`. 11-insights §7 calcula «sin conexión» por heartbeat.
- **Impacto:** Un `forge logout`/`login` o un `forge setup` repetido crea otro dispositivo; el viejo sale «sin conexión» en rojo en Ajustes y Salud. Dos columnas de última señal y de versión pueden divergir.
- **Propuesta:** Reutilizar el `deviceId` guardado en `~/forge/state` (o una huella de máquina) en `POST /devices` (idempotente por persona + huella); quitar `last_seen_at`/`cli_version` de `devices` o definir cuál manda.
- **Verificación:** devices (07:13) no tiene identificador de máquina ni clave única, así que cada login puede crear otro dispositivo. Ningún documento dice dónde guarda el CLI su deviceId: no figura en state.db (08:53). cli_version está a la vez en devices y en device_status.

### F107 · Los proyectos Redmine sin cliente no tienen tabla, pero se cuentan y llevan importe
`docs/architecture/09-api-spa.md:61` · P1 · omision · **decidir** · candidatos Redmine

- **Evidencia:** 03:21 un Project «Siempre pertenece a un cliente»; 07:34 `projects(id, client_id → clients, …)`. 09:61 «Por decidir»: proyectos de Redmine sin cliente; 09:12 `GET /me` cuenta «cosas por decidir en Catálogo»; Catalog.dc.html:500 `eur.format(p.use) + ' sin cliente.'`; phase-2:38 «un proyecto Redmine nuevo aparece como candidato». Buscado: candidat, sin cliente, pending project en 07: nada.
- **Impacto:** P2.3a no sabe si `catalog.syncRedmine` guarda los candidatos (¿dónde?) o si `GET /redmine/candidates` llama a Redmine en vivo (¿con qué clave? ¿cómo cuenta `GET /me`?). El importe «N € sin cliente» no tiene origen: un uso no puede imputarse a una tarea de un proyecto fuera del catálogo (04:367 → `charge_code_error`).
- **Propuesta:** Permitir `projects.client_id NULL` (candidato) con `external_ref` y estado, o tabla `redmine_project_candidates`; definir el importe como Σ usos de work items con `charge_code_error = unknown_project` o quitarlo del prototipo.
- **Verificación:** projects exige client_id (07:34) y charge_codes cuelga de projects, así que no hay dónde guardar candidatos ni sus tareas. Por eso no puede haber usos imputados a ellos, y el importe «sin cliente» del prototipo (Catalog:500) no se puede calcular. Ninguna tabla de candidatos en 07.

### F146 · Los proyectos de Redmine sin cliente no tienen tabla y su importe «96,40 € sin cliente» no tiene fuente
`docs/design/visual-direction.md:229` · P3 · sin-trazar · **decidir** · Candidatos de proyecto Redmine

- **Evidencia:** 07-data-model.md:34 «projects(id, client_id → clients, …)» (client_id no es NULL) y 03-domain.md:70 «Un Project pertenece a exactamente un Client»; project_members (07:36) cuelga de projects; Catalog.dc.html:430 «rid: 412, members: '3 miembros', client: '', use: 96.4»; visual-direction.md:229 «(«96,40 € sin cliente.»»; 04-acl.md:367 una tarea de proyecto sin dar de alta «no se enlaza» y `charge_code_error` (07:41) solo guarda el motivo, no el id Redmine.
- **Impacto:** No hay dónde guardar candidatos ni sus miembros/tareas antes de asignar cliente, y no se puede calcular el gasto pendiente de un proyecto que aún no está en el catálogo: P2.3a no puede cumplir la pantalla.
- **Propuesta:** Permitir `projects.client_id NULL` mientras es candidato (con estado) y guardar en `work_items` el id Redmine leído, para sumar el gasto de las issues que apuntan a tareas de ese proyecto; o quitar el importe de la fila.
- **Verificación:** projects.client_id no es nulo (07:34) y los candidatos solo salen de GET /redmine/candidates (09:15, 04:336). charge_code_error=unknown_project (07:41) no guarda el id del proyecto de Redmine, así que no hay forma de calcular «96,40 € sin cliente» ni el número de miembros de un candidato.

### F164 · P1.3a tiene que auditar la sustitución de medidas en audit_log, que pertenece al esquema valuation y no existe hasta P2.2
`docs/phases/phase-1.md:37` · P4 · contradiccion · **decidir** · audit_log / sustitución por parserRev

- **Evidencia:** phase-1.md:37 «sustitución de medidas por parserRev mayor»; 03-domain.md:69 «sustituye las medidas (auditado, D56)»; 07-data-model.md:80 «antes/después en audit_log»; audit_log está en § valuation (07:133); 07:3 «un módulo solo escribe en su esquema». 10-cross-cutting.md:15 audita también «revocaciones» (P1.3a). Lee de P1.3a: «07 (§ identity, § usage, pricing.subscriptions)»
- **Impacto:** P1.3a no puede auditar sin crear tablas de otro módulo ni saltarse la regla de propiedad. Habría que migrar después.
- **Propuesta:** Mover audit_log a shared (esquema propio, escribible por todos con un puerto común) y crearla en P1.2; añadir esa sección de 07 al «Lee» de P1.3a.
- **Verificación:** audit_log está en § valuation (07:133) y 07:3 dice que cada módulo solo escribe en su propio esquema. Sin embargo, usage tiene que auditar la sustitución por parserRev (03:69, 07:80) en P1.3a, y identity las revocaciones (10:15), antes de que exista valuation.

### F176 · No se define cómo se hace la coincidencia automática de alias, ni quién crea los alias de lo ingerido ni quién rellena usage_events.model_id
`docs/phases/phase-2.md:11` · P4 · omision · **decidir** · ModelAlias / usage_events.model_id

- **Evidencia:** phase-2.md:11 «ModelAlias (auto por coincidencia con models.dev; pending si ambigua)»; :14 «alias claude-sonnet-5-5-20261015 → anthropic/claude-sonnet-5.5»; 03-domain.md:125 «creando alias pendientes (...) si no hay coincidencia»; 07-data-model.md:71 usage_events.model_id NULL (esquema usage, que solo escribe usage, 07:3). Buscado «coincidencia», «ModelResolver», «model_id»: no hay regla de normalización ni dueño
- **Impacto:** Cada agente inventa su normalización (sufijo de fecha, guiones/puntos). No queda claro si model_id se guarda en el evento o se resuelve al valorar; los eventos de F1 se quedan sin alias.
- **Propuesta:** Documentar la regla (quitar el sufijo -AAAAMMDD, guiones entre dígitos → puntos, buscar en api_price_provider). Resolver el modelo en valuation a partir de model_raw (quitar usage_events.model_id) y que el barrido valuation.value cree los alias pending que falten.
- **Verificación:** 03:125 dice que pricing crea los alias pendientes, pero no hay regla de coincidencia o normalización (el test de phase-2:14 no la explica). Tampoco se dice qué módulo escribe usage_events.model_id: está en el esquema usage y pricing no puede escribirlo (07:3).

### F179 · catalog.syncRedmine escribe project_time_entries, que está en el esquema timesheets
`docs/phases/phase-2.md:35` · P4 · contradiccion · **decidir** · project_time_entries

- **Evidencia:** phase-2.md:35 «job catalog.syncRedmine (...) horas de todo el proyecto, D52»; 07-data-model.md:151 project_time_entries está en § timesheets; 07:3 «un módulo solo escribe en su esquema». Lee de P2.3a: «07 (§ identity, catalog)»
- **Impacto:** O se salta la regla de propiedad (y falla dependency-cruiser), o la tabla se cambia de sitio con una migración después.
- **Propuesta:** Mover project_time_entries a catalog (o hacer que timesheets la sincronice con su propio job) y poner la sección correcta en el «Lee» de P2.3a.
- **Verificación:** project_time_entries está en § timesheets (07:151) y lo escribe catalog.syncRedmine (03:135, phase-2:35). Eso viola 07:3, y el «Lee» de P2.3a no incluye § timesheets.

## S3 · API

### F030 · «Se corrige a mano el precio» sin endpoint, y sin clave única para el snapshot diario
`docs/architecture/04-acl.md:374` · P1 · omision · **corregir-doc** · price_versions

- **Evidencia:** 04:374 «Si un precio cambió en ese intervalo, se corrige a mano en el alias/precio y se revalora»; 09:16-17 solo `PATCH /model-aliases/{id}` y `POST /subscriptions/{id}/unit-prices`; 07:97 `price_versions(id, provider, model_key, …, valid_from, source_hash)` sin UNIQUE.
- **Impacto:** No hay forma soportada de corregir un `price_version` (habría que tocar la BD); repetir la carga inicial o el snapshot del mismo día puede duplicar versiones y hacer `priceAt` ambiguo.
- **Propuesta:** UNIQUE(provider, model_key, valid_from); la corrección manual se hace insertando una versión fechada por migración/seed (documentarlo) o se añade `POST /price-versions` para manager.
- **Verificación:** 04:374 «se corrige a mano en el alias/precio», pero 09:16-17 solo tiene PATCH /model-aliases y unit-prices, no hay escritura de price_versions. 07:97 price_versions no tiene UNIQUE(provider, model_key, valid_from).

### F034 · Concurrencia en confirmar día, editar minutos y cerrar mes sin regla
`docs/architecture/05-attribution.md:78` · P7 · omision · **decidir** · Confirmar día / editar minutos / cerrar mes

- **Evidencia:** 05-attribution.md:78 «Confirmar día: exige que no quede nada “Sin tarea”»; 09-api-spa.md:13 `PATCH …/lines/{lineId} {minutes}` y `POST …/confirm` sin versión; 09:18 `POST /periods/{p}/close`; busqué «concurren|If-Match|ETag|versión de la hoja»: nada. Los barridos (D102) imputan usos nuevos cada 5 min mientras la persona revisa.
- **Impacto:** Un uso que llega entre abrir la hoja y confirmar se congela sin que la persona lo haya visto (o queda «Sin tarea» y el confirm falla sin explicación); una pestaña vieja puede editar minutos de un día ya confirmado en otra; dos managers pueden cerrar el mismo mes con checklists distintos.
- **Propuesta:** Que `GET /me/timesheets/{date}` devuelva una versión y que `confirm` y `PATCH` la exijan (409 si cambió); `PATCH` sobre un día confirmado → 409; `close` idempotente con bloqueo de fila en `periods` y 409 si ya está cerrado.
- **Verificación:** 09:13 PATCH lines, confirm y 09:18 close no tienen versión, ETag ni If-Match. Tampoco hay regla para un confirm en paralelo con un cierre de mes o con barridos que imputan usos nuevos. Buscados concurren, ETag, If-Match: nada.

### F052 · Baja de una persona y revocación de sus dispositivos sin actor ni vía
`docs/architecture/07-data-model.md:12` · P1 · omision · **decidir** · persons / devices

- **Evidencia:** 07:12 `persons.deactivated_at`; 07:14 `devices.revoked_at`. Solo `DELETE /me/devices/{id}` (09:10, la propia persona). Buscado: deactivated, baja, se va, borrado de persona, RGPD en todos los docs: sin resultados fuera de 07.
- **Impacto:** Cuando alguien deja el equipo nadie puede desactivarlo ni revocar su dispositivo: su daemon sigue enviando si su token sigue vivo, aparece «sin conexión» para siempre en Salud y cuenta en checklists de cierre.
- **Propuesta:** Desactivar `persons` al recibir un JWT sin rol o por acción de manager (`PATCH /admin/persons/{id}`), revocando sus dispositivos; o declarar fuera del MVP con la limpieza manual por SQL documentada.
- **Verificación:** persons.deactivated_at (07:12) no aparece en ningún otro sitio. No hay endpoint ni actor para dar de baja a una persona ni para que un manager revoque dispositivos ajenos: 09:10 solo tiene DELETE /me/devices/{id} y 10:9 dice «revocables desde SPA».

### F068 · Corregir un precio por crédito mal metido no está definido
`docs/architecture/07-data-model.md:91` · P1 · ambiguedad · **corregir-doc** · subscription_unit_prices

- **Evidencia:** 07:91-92 `PRIMARY KEY(subscription_id, valid_from)`; 09:17 solo `POST /subscriptions/{id}/unit-prices`; visual-direction:234 «el precio por crédito se cambia como versión nueva desde una fecha».
- **Impacto:** Un segundo POST con la misma fecha da conflicto de PK sin respuesta definida (¿409? ¿sustituye?); un error de tecleo no se puede retirar.
- **Propuesta:** Definir que POST con la misma `valid_from` sustituye el valor (auditado) si el periodo está abierto y 409 si afecta a un mes cerrado.
- **Verificación:** La PK (subscription_id, valid_from) está en 07:91-92 y la API solo tiene POST (09:17). Ningún documento dice qué pasa al repetir la misma fecha (¿upsert o 409?) ni cómo se corrige un precio mal metido. 04:374 habla de corregir a mano para precios de models.dev, no para el precio por crédito.

### F072 · No se puede deshacer una asignación manual
`docs/architecture/07-data-model.md:116` · P1 · omision · **decidir** · manual_assignments

- **Evidencia:** 07:116 `manual_assignments(usage_event_id PRIMARY KEY, …)`; 09:13 solo `POST …/assign`; DESIGN.md:182 enlace de acción «Deshacer». Buscado: deshacer, desasignar, DELETE assign: nada.
- **Impacto:** Una asignación equivocada solo se corrige reasignando a otro destino; no se puede volver a «lo que dice la rama», y el recálculo nunca vuelve al valor automático.
- **Propuesta:** Añadir `DELETE /me/timesheets/{date}/assign {usageEventIds|groupKey}` (borra la fila y lanza `attribution.recompute`), solo con el día sin confirmar.
- **Verificación:** La API solo tiene POST …/assign (09:13). Reasignar es posible porque la PK sobrescribe, pero no hay forma de quitar una asignación manual para volver a la rama o a «Sin tarea». DESIGN.md:182 solo define el estilo del enlace «Deshacer». Baja a S3 porque lo que falta es un endpoint.

### F086 · Ningún paquete envía los fallos de doctor en el heartbeat ni implementa forge doctor --fix
`docs/architecture/08-cli.md:17` · P4 · sin-trazar · **corregir-doc** · doctor en heartbeat y doctor --fix

- **Evidencia:** 08-cli.md:17 «Los fallos van también en el heartbeat → /admin/health» y «forge doctor --fix reaplica la config»; 07-data-model.md:19 device_status.doctor jsonb; P1.6 (phase-1.md:87) solo envía «el estado de cada recolector»; P1.7 (:100) no menciona heartbeat ni --fix. Lo consumen 11-insights.md:174 («VS Code sin configurar: fallo de doctor») en P2.4b y P2.4d. Buscado «doctor --fix» en phases: sin resultado
- **Impacto:** Ajustes y Salud no pueden mostrar «VS Code sin configurar»; la aceptación de P2.4d no tiene datos.
- **Propuesta:** Añadir a P1.7: el daemon ejecuta las comprobaciones de doctor (p. ej. cada hora), las envía en device_status.doctor, y doctor --fix.
- **Verificación:** P1.6 (phase-1:87) solo envía el estado de los recolectores. P1.7 (:100) no menciona el heartbeat ni --fix. Grep de «doctor --fix» en phases: nada. Aun así, P2.4d y 11:174 lo consumen.

### F088 · El daemon no sabe qué hacer con `duplicated`/`superseded`, 401, 403 de dispositivo revocado ni 429 del rate limit
`docs/architecture/08-cli.md:32` · P5 · ambiguedad · **corregir-doc** · CLI ↔ API: respuestas de error

- **Evidencia:** 08-cli.md:32 «borrar de la cola al recibir `accepted` … Los `rejected` pasan a `dead_letter`»; 09-api-spa.md:9 respuesta «{accepted, duplicated, superseded, rejected[]}»; 10-cross-cutting.md:9 «el servidor rechaza eventos de dispositivos revocados»; 10-cross-cutting.md:13 «rate limit por dispositivo en ingesta» (sin valor).
- **Impacto:** Leído al pie de la letra, los eventos `duplicated` o `superseded` no se borran de la cola y se reenvían siempre. Un 403 por dispositivo revocado o un 401 por sesión caducada se reintenta con backoff para siempre sin avisar a la persona; un 429 durante el backfill del mes no tiene regla (¿respetar `Retry-After`?) ni límite fijado para probarlo.
- **Propuesta:** Decir que se borra todo evento del lote salvo los `rejected`; 401/`invalid_grant` y 403 de dispositivo → parar envío, estado «sesión caducada/dispositivo revocado» en `forge status`, statusline y doctor; 429 → respetar `Retry-After`; fijar el límite por dispositivo (compatible con backfill).
- **Verificación:** 08:32 solo trata accepted, rejected y el fallo genérico con backoff. No define qué hacer con duplicated o superseded, con un 401 sin refresh válido, con un 403 por dispositivo revocado (10:9) ni con un 429 del rate limit (10:13, sin valor).

### F090 · Los rechazos van a dead_letter sin reproceso: un rechazo por error del servidor pierde el uso para siempre
`docs/architecture/08-cli.md:32` · P7 · omision · **decidir** · Cola local dead_letter

- **Evidencia:** 08-cli.md:32 «Los `rejected` pasan a `dead_letter` con su motivo, se cuentan en el heartbeat y no bloquean la cola»; busqué «dead_letter» en todo el alcance: solo 08:32, 08:53, phase-1:50, phase-1:53; ninguna mención a reintento, caducidad, reenvío ni a una relectura desde ella. El cursor ya avanzó, así que `resync` solo recupera si el harness conserva los datos (Claude Code ~30 días, VS Code truncado).
- **Impacto:** Un bug de validación en el servidor o un cambio de contrato (F1) deja eventos en dead_letter sin camino de vuelta; en VS Code el fichero ya se truncó.
- **Propuesta:** Clasificar rechazos en permanentes (schema inválido) y reintentables (p. ej. 403 por dispositivo, 5xx, motivo desconocido); reenviar la dead_letter cuando cambia la versión del CLI o el servidor lo pida en la respuesta del heartbeat; retener la dead_letter N días y mostrar el contador en Salud.
- **Verificación:** Ningún documento dice cómo se reprocesa dead_letter. La pérdida queda mitigada en parte: un manager puede pedir relectura (resync_requests, D104, 09:25) mientras el harness conserve los datos. No es una pérdida segura en todos los casos, así que la bajo de S1 a S3.

### F091 · No está definido de dónde salen minCliVersion y latestCliVersion
`docs/architecture/08-cli.md:102` · P4 · omision · **decidir** · minCliVersion / latestCliVersion

- **Evidencia:** 08-cli.md:102 «El servidor publica latestCliVersion y minCliVersion»; phase-1.md:37 (P1.3a) la respuesta del heartbeat lleva minCliVersion; 10-cross-cutting.md:60, la lista de variables, no las incluye. Buscado «minCliVersion» en 07: no hay tabla
- **Impacto:** P1.3a y P1.7 eligen fuentes distintas (variable, fichero, release). La autoactualización depende de este valor.
- **Propuesta:** Variables de entorno MIN_CLI_VERSION y LATEST_CLI_VERSION (o que latest sea la mayor de /downloads), documentadas en 10 § Despliegue y leídas en P1.3a.
- **Verificación:** 02:119, 08:75, 08:102 y 09:10 dicen que el servidor «publica» minCliVersion, pero ningún documento dice de dónde sale: no está en las variables (10:60) ni en ninguna tabla de 07.

### F094 · Qué hace el daemon con un 403 de lote completo y con la cola del deviceId antiguo tras revocar o reinstalar
`docs/architecture/09-api-spa.md:9` · P7 · omision · **decidir** · Dispositivo revocado / reinstalado

- **Evidencia:** 09-api-spa.md:9 «el `deviceId` debe ser de la persona del token, si no 403»; 10-cross-cutting.md:9 «el servidor rechaza eventos de dispositivos revocados»; prototipo Settings.dc.html:400 «Dejará de enviar y su uso pendiente se perderá. Lo ya recibido se queda.»; 08-cli.md:10 `forge login` «registro de dispositivo»; 08-cli.md:21 `uninstall` «conserva `~/forge` para reinstalar sin perder cola ni cursores». No se dice dónde se guarda el deviceId (08:53 no lo lista en state.db), si un re-login reutiliza el dispositivo o crea otro, ni qué hace el daemon ante 403 (¿backoff infinito? ¿borra la cola?).
- **Impacto:** Tras quitar un dispositivo por error, o reinstalar y volver a hacer login, la cola con el deviceId antiguo recibe 403 para siempre o se descarta; el texto del prototipo afirma una pérdida que ningún documento especifica y que contradice el principio «retrasa, no pierde» (D104).
- **Propuesta:** Especificar en 08: deviceId en `state.db/settings`; `forge login` en una máquina con deviceId vigente lo reutiliza; ante 403 por revocación el daemon para de enviar, lo muestra en `forge status`/statusline y, tras un nuevo login, reetiqueta la cola con el nuevo deviceId (el eventId no incluye el dispositivo, así que no duplica). Documentar la consecuencia real en visual-direction §Ajustes.
- **Verificación:** Que se pierda lo pendiente al revocar es deliberado (prototipo Settings:400). Pero no está definido dónde se guarda el deviceId (08:53), si un re-login o una reinstalación reutiliza el dispositivo (08:21 conserva la cola), ni qué hace el daemon ante un 403 de lote completo. Se solapa con F085 y F088. Lo bajo de S1 a S3.

### F095 · La clave Redmine no tiene estados inválida ni quitada
`docs/architecture/09-api-spa.md:12` · P2 · omision · **decidir** · credentials (Redmine)

- **Evidencia:** 09-api-spa.md:12 solo «PUT /me/credentials/redmine»; visual-direction.md:255 «Cambiar clave ... o Quitar»; 04-acl.md:335 validación solo «Al guardar la clave»; 09-api-spa.md:43 contador de Ajustes por «falta de clave Redmine». Busqué 'DELETE /me/credentials', '401', 'clave inválida/revocada': nada.
- **Impacto:** Quitar no tiene endpoint; una clave revocada en Redmine hace fallar sync y export en silencio (el contador solo ve que falta); si la nueva clave es de otro usuario Redmine, la reconciliación por user_id=me no encuentra las entradas antiguas y duplica.
- **Propuesta:** DELETE /me/credentials/redmine; estado invalid al recibir 401 (cuenta en el contador de Ajustes como «clave que no vale»); impedir que la clave cambie de redmine_user_id o avisar.
- **Verificación:** visual-direction:255 ofrece «Quitar» la clave, pero no hay DELETE /me/credentials/redmine. Tampoco hay estado de clave inválida: 04:335 solo valida al guardar, y no se dice qué hacer si Redmine devuelve 401 al exportar.

### F098 · Alta, edición y archivo de proyectos sin endpoint definido ni paquete
`docs/architecture/09-api-spa.md:15` · P1 · omision · **corregir-doc** · projects

- **Evidencia:** 09:15 «`/projects`» sin verbos; phase-2:36 P2.3a solo lista «API `/v1/clients`»; mechanical.md: `/projects`, `/charge-codes`, `/work-items` «no aparece en fases». 07:34 `projects.archived_at` sin escritor (grep archived_at: solo 07). D86 (decisions:45) «uno archivado no se puede elegir para un proyecto».
- **Impacto:** El manager no puede dar de alta un candidato con su cliente (la aceptación de P2.3a lo exige) ni cambiar de cliente o archivar un proyecto; nadie implementa `GET /charge-codes` ni `GET /work-items`.
- **Propuesta:** Definir `POST /projects {redmineProjectId, clientId}`, `PATCH /projects/{id}` (cliente, archivar) y asignar `/projects`, `/charge-codes`, `/work-items` a P2.3a; decidir si `archived_at` lo pone el manager o el sync al archivarse en Redmine.
- **Verificación:** La escritura de /projects no tiene verbos (09:15). P2.3a solo entrega /v1/clients (phase-2:36), aunque su aceptación pide asignar cliente a un candidato (phase-2:38). Ningún endpoint ni paquete escribe projects.archived_at.

### F099 · Varios endpoints de 09 no tienen paquete que los implemente o no tienen consumidor
`docs/architecture/09-api-spa.md:15` · P3 · sin-trazar · **corregir-doc** · Endpoints de catálogo y periodos

- **Evidencia:** 09:15 «`/projects`, `GET /charge-codes?projectId&q`, `GET /work-items?q`»; phase-2.md:36 P2.3a solo «API `/v1/clients`»; phase-3.md:33-35 P3.3 no nombra `/periods…` ni `/reports/clients/{id}` (mechanical.md: endpoint-only-in-09). `GET /charge-codes` y `GET /work-items?q` no los usa ninguna pantalla (Horas usa `/me/assign-targets`, 09:13) y `forge use` (08:13 «Selector difuso») no dice de qué endpoint saca la lista.
- **Impacto:** El alta de un proyecto (asignar cliente a un candidato, aceptación de P2.3a) no tiene endpoint en ningún entregable; se implementarán endpoints sin uso o faltará el de `forge use`.
- **Propuesta:** Añadir `GET/POST/PATCH /projects` a P2.3a, `/periods…` y `/reports/clients/{id}` a P3.3, decir que `forge use` usa `/me/assign-targets` y quitar `GET /charge-codes` y `GET /work-items?q` si no hay consumidor.
- **Verificación:** Siguen sin paquete ni consumidor GET /charge-codes y GET /work-items?q (Horas usa /me/assign-targets), y forge use no dice qué endpoint usa. La parte de P3.3 sí está cubierta: su «Lee» incluye 09 § periodos e informes (phase-3:31).

### F100 · Transiciones del alias de modelo incompletas y solo se listan los pending
`docs/architecture/09-api-spa.md:16` · P2 · omision · **decidir** · model_aliases.status

- **Evidencia:** 07-data-model.md:95 «status /*auto|confirmed|pending|unpriced*/»; 09-api-spa.md:16 «GET /model-aliases?status=pending, PATCH /model-aliases/{id}»; decisions.md:118 D103 «Si más tarde aparece el precio, se asigna el modelo»; 06-valuation.md:72 «alias de modelos sin decidir = 0» bloquea el cierre. No se define: si pending pasa solo a auto cuando models.dev publica el modelo, si un auto erróneo se puede corregir, qué transiciones admite el PATCH, ni si un pending sin usos en el mes bloquea ese mes.
- **Impacto:** Un unpriced o auto no aparece en ninguna pantalla para corregirlo; un alias pending de diciembre bloquea el cierre de noviembre si la guarda es global.
- **Propuesta:** PATCH admite pending/auto/unpriced → confirmed y pending/auto → unpriced; GET acepta cualquier status; el sync de models.dev reevalúa los pending; el checklist cuenta alias pending con usos en el periodo.
- **Verificación:** 07:95, 09:16 y P2.1 definen los estados del alias, pero no las transiciones: si pending pasa solo a auto, si un auto se puede corregir, qué admite el PATCH, ni si un pending sin usos en el mes bloquea el cierre (06:72).

### F101 · `week` decide la semana, pero no qué mes muestra «Tu gasto» ni el formato de semana en cambio de año
`docs/architecture/09-api-spa.md:19` · P6 · ambiguedad · **corregir-doc** · Tu trabajo: semana y mes

- **Evidencia:** 09-api-spa.md:19 `GET /dashboards/home?week&personId*` (… «gasto del mes por día y suscripción con previsión»); 11-insights.md:90 «semana (lunes a domingo)».
- **Impacto:** Una semana que cruza meses (p. ej. del 30-nov al 6-dic) o años (2026 tiene semana ISO 53) no dice qué mes de gasto se muestra; sin formato fijado (ISO 2026-W53, fecha del lunes) el cliente y la API pueden discrepar.
- **Propuesta:** `week` = fecha del lunes (YYYY-MM-DD, Madrid); el gasto del mes es el del mes del día de hoy si la semana es la actual y, si no, el del domingo de la semana.
- **Verificación:** 09:19 recibe week, pero «gasto del mes» no dice qué mes es cuando la semana cruza meses o es pasada. Tampoco se define el formato de week (¿ISO 2026-W53?).

### F102 · El coste de PR es para «todos», pero su único consumidor es la Action del plan B, que no tiene JWT de persona
`docs/architecture/09-api-spa.md:22` · P3 · ambiguedad · **decidir** · GET /change-requests/cost

- **Evidencia:** 09:22 «`GET /change-requests/cost?repo=…&number=…` | todos»; decisions.md:39 D17 «plan B: Action reutilizable contra el mismo endpoint»; el comentario lo publica el job `reporting.prComment` (03-domain.md:136), no este endpoint.
- **Impacto:** Sin pantalla que lo use y con una autenticación que una Action no puede cumplir, el endpoint se implementará sin consumidor o con una vía de acceso no decidida.
- **Propuesta:** Quitarlo del MVP (el plan B es contingencia) o definir un token de servicio para la Action.
- **Verificación:** La Action del plan B (D17) no tiene JWT de persona y no se define su autenticación. Ninguna pantalla consume el endpoint: el comentario lo publica el job reporting.prComment (phase-3:12).

### F104 · El estado de Primeros pasos no se guarda y la recuperación del mes no tiene señal de fin
`docs/architecture/09-api-spa.md:53` · P2 · omision · **decidir** · Primeros pasos

- **Evidencia:** 09-api-spa.md:53 «avanza solo con el primer heartbeat ... recuperación del mes ... Terminar más tarde → Tu trabajo con recordatorio»; visual-direction.md:269 «Tu trabajo, que recuerda cuántos pasos faltan»; visual-direction.md:275 «al acabar, Revisar el primer día». Ni GET /me ni el heartbeat (08-cli.md:34) ni 07 tienen dónde guardar los pasos hechos o el avance del backfill.
- **Impacto:** El paso 4 no puede saber cuándo acaba la recuperación y Tu trabajo no puede contar los pasos que faltan.
- **Propuesta:** El heartbeat lleva el avance del backfill por recolector (en device_status.collectors) y GET /me devuelve los pasos de onboarding derivados (dispositivo, clave, backfill terminado).
- **Verificación:** Algunos pasos se pueden deducir (hay dispositivo, hay clave), pero no hay dónde guardar el paso 1 ni ninguna señal de avance o fin de la recuperación del mes: ni en el heartbeat (08:34) ni en 07. La SPA la necesita (visual-direction:275, phase-2:89).

### F106 · Proyectos (todos) enlaza al informe de cada cliente, pero el informe y los periodos son solo de manager
`docs/architecture/09-api-spa.md:58` · P3 · contradiccion · **decidir** · Proyectos → Informe de cliente

- **Evidencia:** 09:58 «`/projects` | Proyectos | todos (agregado) … Por cliente, enlace a su último informe»; 09:21 «Informes | `GET /reports/clients/{id}…` | manager»; 09:18 «Periodos | `GET /periods` … | manager»; phase-3.md:23 «enlace al informe de cada cliente».
- **Impacto:** Un no manager verá un enlace que da 403, o el implementador abrirá el informe a todos sin decisión (D10 permite agregados por cliente, pero 09 dice manager).
- **Propuesta:** Mostrar el enlace solo a managers (lo más simple y reversible) o abrir `GET /reports/clients/{id}` en lectura a todos, ya que no lleva nombres.
- **Verificación:** 09:58 y visual-direction:196/119 ponen en Proyectos (todos) un enlace a cada informe de cliente, pero /reports y GET /reports son solo para managers (09:21, 09:60). Falta decir que el enlace solo lo ve un manager.

### F110 · «Último mes», «3 meses», «6 meses» y «mes anterior» no dicen si incluyen el mes abierto
`docs/architecture/09-api-spa.md:75` · P6 · ambiguedad · **corregir-doc** · Filtros de periodo de Equipo y Proyectos

- **Evidencia:** 09-api-spa.md:75 «Filtros: periodo (último mes, 3 meses, 6 meses)»; 09:58 Proyectos «Periodo: mes, mes anterior, 3 meses»; 11-insights.md:144 H3 «periodo actual / anterior de la misma duración».
- **Impacto:** Pueden ser meses naturales cerrados, meses que incluyen el actual o 30/90 días móviles; H3, las variaciones ≥ 25 % y el rojo de Equipo cambian según la lectura, y el parámetro `period` de la API no tiene formato.
- **Propuesta:** Periodos = meses naturales de Madrid; «último mes» = mes en curso (provisional); «3/6 meses» = el actual y los 2/5 anteriores; periodo anterior = los mismos meses desplazados; fijar el formato de `period` (YYYY-MM o YYYY-MM..YYYY-MM).
- **Verificación:** Ni 09:58/75, ni visual-direction:156, ni 11:144 dicen si «último mes», «3 meses», etc. son meses naturales cerrados o ventanas móviles que incluyen el mes abierto.

### F111 · Caducidad de la sesión offline e invalid_grant sin tratar en el CLI ni en el realm
`docs/architecture/10-cross-cutting.md:7` · P7 · omision · **decidir** · Sesión offline de Keycloak

- **Evidencia:** 10-cross-cutting.md:7 `forge-cli` con `offline_access`; 08-cli.md:54 «solo el daemon refresca el token»; busqué «caduc|expir|invalid_grant|Offline Session»: sin resultados sobre caducidad del refresh token ni parámetros del realm.
- **Impacto:** Con los valores por defecto de Keycloak una sesión offline sin uso caduca (p. ej. el Mac de casa); el daemon deja de enviar y la SPA lo muestra como «sin conexión» con el consejo «ejecuta `forge doctor`», cuando lo que hace falta es `forge login`.
- **Propuesta:** Fijar en `deploy/keycloak/` los tiempos de sesión offline (idle y max) y en 08: ante `invalid_grant` el daemon conserva la cola, lo indica en `forge status`, statusline y heartbeat no puede llegar, así que la SPA muestra «Sin conexión» con el remedio `forge login`.
- **Verificación:** Grep de caducidad, invalid_grant y offline session: nada. No se definen los parámetros de la sesión offline del realm ni qué hace el daemon cuando caduca (aviso, statusline, re-login).

### F113 · Revocar un dispositivo no revoca su sesión offline de Keycloak; un portátil perdido da acceso completo a la API
`docs/architecture/10-cross-cutting.md:9` · P7 · omision · **decidir** · Token de dispositivo (Keycloak offline)

- **Evidencia:** 10-cross-cutting.md:9 «revocables desde SPA; el servidor rechaza eventos de dispositivos revocados» (solo eventos); 10:8 refresh token en «fichero `0600` en macOS/Linux/WSL» (sin cifrar); 10:7 `forge-cli` «público, device authorization grant, `offline_access`» con la misma audiencia `forge-api`; 08-cli.md:10 `logout` sin efecto en servidor. Busqué «revoc», «logout», «perdid|robad»: nada sobre revocar la sesión de Keycloak.
- **Impacto:** Con el fichero de credenciales de un portátil perdido se obtienen access tokens de la persona: `PUT /me/credentials/redmine`, confirmar días (envía horas a Redmine con su clave) y, si es manager, cerrar meses o leer el detalle de todos. Revocar en la SPA no lo impide.
- **Propuesta:** Al revocar un dispositivo, revocar su sesión offline en Keycloak (admin API o token revocation) y guardar en `devices` el id de sesión; `forge logout` revoca el refresh token. Limitar el token del CLI a un scope de dispositivo (ingesta, heartbeat, contexto, canales) sin rol manager.
- **Verificación:** 10:9 solo rechaza eventos. Nada revoca la sesión offline de Keycloak del dispositivo, así que su refresh token sigue dando acceso al resto de la API como esa persona.

### F115 · El rate limit por dispositivo en la ingesta no lo construye ningún paquete
`docs/architecture/10-cross-cutting.md:13` · P4 · sin-trazar · **decidir** · Rate limit de ingesta

- **Evidencia:** 10-cross-cutting.md:13 «Validación Zod de todo payload; límites de tamaño de lote; rate limit por dispositivo en ingesta»; P1.3a (phase-1.md:37-40) no lo menciona. Buscado «rate limit» en docs/phases: sin resultado
- **Impacto:** La medida de seguridad no se implementa, o se implementa sin umbral y aparecen 429 que el CLI no sabe tratar (P1.3b no contempla 429).
- **Propuesta:** Añadirlo a P1.3a con un umbral y su respuesta 429 + Retry-After, que el backoff del CLI (P1.3b) respete; o quitarlo de 10 si no aporta con 7 personas.
- **Verificación:** Grep de «rate limit» en docs/phases: nada. P1.3a (phase-1:37-40) no lo incluye.

### F116 · Límites de ingesta sin cifras y en conflicto potencial con el backfill
`docs/architecture/10-cross-cutting.md:13` · P7 · no-verificable · **corregir-doc** · Ingesta (DoS / masiva)

- **Evidencia:** 10-cross-cutting.md:13 «límites de tamaño de lote; rate limit por dispositivo en ingesta» sin valores; 09-api-spa.md:9 «lote ≤ 500, gzip» sin tamaño máximo comprimido ni descomprimido; 07-data-model.md:16-19 `device_status.collectors/doctor jsonb` sin límite; D25 backfill del mes al instalar (≈ 1.500 llamadas/día × hasta 30 días por dispositivo, 02:110). El heartbeat no cita la comprobación de propietario del dispositivo (solo la ingesta, 09:9).
- **Impacto:** No se puede escribir el test de aceptación del rate limit; un límite bajo bloquea el backfill y uno inexistente permite una bomba gzip o un heartbeat de megas.
- **Propuesta:** Fijar cifras: cuerpo ≤ 1 MB comprimido y ≤ 10 MB descomprimido (rechazar antes de descomprimir más), N lotes/min por dispositivo que admitan el backfill (p. ej. 60), `collectors`/`doctor` ≤ 64 KB; el heartbeat comprueba que el dispositivo es de la persona (403).
- **Verificación:** No hay cifras de rate limit, de tamaño comprimido o descomprimido, ni del jsonb del heartbeat. Hay riesgo de chocar con el backfill de D25. Es distinto de F115 (aquí faltan los valores, allí el paquete).

### F119 · Salud no muestra el estado de GitHub (webhooks, instalación de la App), Redmine, models.dev ni BCE más allá de «trabajos fallidos»
`docs/architecture/10-cross-cutting.md:45` · P5 · omision · **decidir** · Salud: estado de integraciones externas

- **Evidencia:** 10-cross-cutting.md:45 lista jobs fallidos, barridos, recolectores, relecturas, alias, avisos del campo «Redmine» y dispositivos; 09-api-spa.md:25 igual; visual-direction.md:247 «trabajos fallidos en rojo («Redmine no responde (503)»)». Buscado «último webhook|firma rechazada|instalación suspendida|última sincronización» en 09/10/11: sin resultados.
- **Impacto:** Un webhook que deja de llegar (secreto cambiado, App suspendida o desinstalada, repo fuera de la selección de la instalación) no es un job y no falla: la imputación por rama se para en silencio. Un precio o FX que no se actualiza desde hace días tampoco aparece si el job «termina» sin datos.
- **Propuesta:** Añadir a `/admin/health` una hoja «Integraciones» con la última sync correcta por integración, el último webhook recibido y los rechazados por firma, con umbral de antigüedad (p. ej. 24 h) que sume al contador de Salud.
- **Verificación:** 10:45, 09:25 y visual-direction:247 solo muestran trabajos fallidos y barridos. Un webhook con firma rechazada, una App suspendida o una sincronización que no corre no producen un job fallido, así que no se ven.

### F147 · «Sincronizar» con Redmine y la hora de la última sincronización no tienen endpoint ni dato
`docs/design/visual-direction.md:232` · P3 · omision · **corregir-doc** · Catálogo · Sincronizar

- **Evidencia:** visual-direction.md:232 «con la hora de la última sincronización con Redmine y «Sincronizar» a la derecha»; Catalog.dc.html:340 «Redmine, hace 2 h <button class="btn">Sincronizar</button>»; 09:15 Catálogo lista `/clients`, `/projects`, `/charge-codes`, `/work-items`, `/redmine/candidates` (ninguno lanza `catalog.syncRedmine`); `sweep_runs` (07:113, 07:134) solo para `attribution.resolve` y `valuation.value`. Buscado: sync, sincroniz en 07, 09, phase-2.
- **Impacto:** P2.3a no sabe cómo exponer la sincronización manual ni de dónde leer «hace 2 h»; el estado vacío de Catálogo («la acción es importar de Redmine», visual-direction.md:283) queda sin acción.
- **Propuesta:** Añadir `POST /catalog/redmine-sync` (manager, encola `catalog.syncRedmine`) y registrar sus pasadas en una fila de `sweep_runs`/equivalente en catalog.
- **Verificación:** 09:61 y visual-direction:232 piden «Sincronizar» y la hora de la última sincronización, pero ningún endpoint de 09:15 lanza catalog.syncRedmine. sweep_runs (07:113, 07:134) solo existe para attribution y valuation.

### F150 · «Quitar» clave, el usuario de Redmine y el estado por herramienta no tienen endpoint ni dato definido
`docs/design/visual-direction.md:255` · P3 · omision · **corregir-doc** · Ajustes › Cuenta y Dispositivos

- **Evidencia:** visual-direction.md:255 «Redmine: con qué usuario estás conectado, la clave enmascarada y el último envío; «Cambiar clave» … o «Quitar»»; 09:12 solo «`PUT /me/credentials/redmine`»; 07:11 `persons.redmine_user_id` (solo id, sin nombre/login); 09:10 «`GET /me/devices`» sin decir que devuelve `device_status` (herramientas, versión, estado, descartados) que pide visual-direction.md:258-260.
- **Impacto:** P2.4b no puede quitar la clave ni mostrar el usuario de Redmine sin otra llamada a Redmine; el contenido de `GET /me/devices` queda a criterio del implementador.
- **Propuesta:** Añadir `DELETE /me/credentials/redmine` y `GET /me/credentials/redmine` (login de `/users/current.json` guardado al validar, últimos 4 caracteres, último envío) y documentar que `GET /me/devices` incluye el último `device_status`.
- **Verificación:** 09:12 solo tiene PUT /me/credentials/redmine: no hay DELETE. persons solo guarda redmine_user_id (07:11), sin login ni nombre para mostrar «con qué usuario estás conectado». GET /me/devices (09:10) no detalla lo que devuelve, aunque 09:63 describe qué enseña la pestaña.

### F151 · Clave Redmine revocada, caducada o quitada: sin endpoint de borrado ni reintento de envíos fallidos
`docs/design/visual-direction.md:255` · P7 · omision · **corregir-doc** · Credencial Redmine

- **Evidencia:** visual-direction.md:255 «“Cambiar clave”, con validación en línea, o “Quitar”»; 09-api-spa.md:12 solo `PUT /me/credentials/redmine` (no hay DELETE); 07-data-model.md:149 `time_entry_exports … status /*pending|sent|failed|deleted*/`; visual-direction:252 «Forge no puede enviar tus horas a Redmine.». No se dice cómo se detecta una clave revocada (401 en el job), si se marca la credencial inválida, ni si los `failed`/`pending` se reenvían al guardar una clave nueva; tampoco qué hace `catalog.syncRedmine` (D52) si la clave elegida falla.
- **Impacto:** La acción «Quitar» de la SPA no tiene API; las horas fallidas por clave revocada se quedan en `failed` sin reenvío; las horas del proyecto pueden pasar a «no disponibles» por una sola clave inválida.
- **Propuesta:** Añadir `DELETE /me/credentials/redmine`; en 04 §Redmine: un 401 marca la credencial como inválida (contador de Ajustes) y no se reintenta hasta guardar otra; al guardar clave nueva se relanzan las exportaciones `pending`/`failed`; D52 prueba la siguiente clave de miembro si una falla.
- **Verificación:** No se dice en ningún sitio cómo se detecta una clave revocada o caducada (un 401 en timesheets.export o en syncRedmine), ni si se marca la credencial como inválida, ni si los envíos failed o pending se reintentan al guardar una clave nueva. La búsqueda de 401, revoc e inválid no encuentra nada.

### F152 · El calendario laboral en Ajustes y en la tira de Cierre no tiene endpoint ni entregable
`docs/design/visual-direction.md:256` · P3 · sin-trazar · **corregir-doc** · D84/D108 calendario laboral en SPA

- **Evidencia:** visual-direction.md:256 ««Tu ficha»: jornada y calendario laboral del año (festivos y días de jornada reducida…), solo lectura»; visual-direction.md:208 tira «raya baja si es laborable sin uso, en blanco los fines de semana y festivos»; 03-domain.md:64 WorkCalendar lo usa «`reporting` (tira de Cierre de mes)»; 09:12/09:18 sin dato de calendario; phase-2.md:80 P2.4b Cuenta solo «(clave Redmine)»; phase-3.md:31-35 P3.3 no cita D108.
- **Impacto:** Ni Ajustes ni Cierre pueden pintar festivos y jornada reducida; los paquetes no lo entregan ni lo prueban.
- **Propuesta:** Añadir `GET /work-calendar?year` (persona) o incluir `hoursByDay` en `GET /periods/{p}/checklist`, y citarlo en los entregables de P2.4b y P3.3.
- **Verificación:** Ningún endpoint de 09 devuelve la jornada o el calendario laboral (ni GET /me ni GET /periods/{p}/checklist). P2.4b (phase-2:80) solo entrega «Cuenta (clave Redmine)» y P3.3 no cita D108, aunque 03:64 dice que reporting usa el calendario para la tira de Cierre.

### F153 · El paso «Tu mes» y el recordatorio de pasos pendientes no tienen señal: el servidor no sabe cuándo termina el backfill
`docs/design/visual-direction.md:275` · P3 · sin-trazar · **decidir** · Primeros pasos · recuperación del mes

- **Evidencia:** visual-direction.md:275 «la recuperación llena la tira día a día, rayada; al acabar, «Revisar el primer día»»; phase-2.md:89 «avanzan solos con el primer heartbeat, la clave de Redmine y la recuperación del mes»; EmptyStates.dc.html:313 «Te faltan 2 de los 4 primeros pasos.» en Tu trabajo; 08:34 heartbeat sin progreso de backfill; 09:19 `dashboards/home` sin estado de primeros pasos.
- **Impacto:** P2.4c no puede marcar «al acabar» ni Tu trabajo contar los pasos que faltan sin un dato nuevo en el heartbeat o en `GET /me`.
- **Propuesta:** Añadir al heartbeat `backfill: {since, done}` por recolector y a `GET /me` el estado de los cuatro pasos; o completar el paso 4 al recibir el primer lote del mes.
- **Verificación:** El heartbeat (08:34) y device_status (07:15-19) no llevan progreso ni fin del backfill, y GET /dashboards/home y GET /me no exponen el estado de los primeros pasos. El paso «recuperación del mes» y el recordatorio de pasos pendientes no tienen fuente de datos.

### F158 · La cuenta atrás hasta la fecha objetivo de cierre en Tu trabajo no tiene endpoint ni paquete
`docs/grilling/decisions.md:109` · P3 · sin-trazar · **corregir-doc** · D100 en Tu trabajo

- **Evidencia:** decisions.md:109 D100 «Desde el día 25, la statusline, `forge status` y Tu trabajo cuentan los días hasta ella»; 09:19 `GET /dashboards/home` (titular, día pendiente, issues…, gasto del mes) sin días al cierre; phase-2.md:79 P2.4b Tu trabajo sin ello; solo P2.5 (phase-2.md:110) en `/me/context`.
- **Impacto:** El recordatorio de cierre en la SPA no se implementará o se sacará de `/me/context`, que es del dispositivo.
- **Propuesta:** Añadir `daysToCloseTarget` (desde el día 25) a `GET /dashboards/home` y a la aceptación de P2.4b.
- **Verificación:** D100 incluye Tu trabajo en la cuenta atrás, pero GET /dashboards/home (09:19), la pantalla (09:52) y P2.4b no la mencionan. Solo existe en /me/context, que es un endpoint de dispositivo (09:11, P2.5).

### F172 · `forge setup` en P1.7 debe mostrar «N imputados solos / M sin tarea», pero la imputación llega en P2.3b y no hay endpoint que lo devuelva
`docs/phases/phase-1.md:99` · P3 · inviable · **corregir-doc** · D31 resumen del backfill

- **Evidencia:** decisions.md:77 D31 «backfill del mes con resumen "N imputados solos / M sin tarea"»; 08:9 «resumen "N imputados solos / M sin tarea"»; phase-1.md:99 P1.7 «backfill desde día 1 del mes con progreso y resumen»; la imputación es P2.3b (phase-2.md:41-48); ningún endpoint de 09 devuelve ese recuento.
- **Impacto:** P1.7 no puede cumplir el resumen; tras el despliegue el CLI sigue sin una fuente para él.
- **Propuesta:** En P1.7 resumir solo usos y coste local enviados; añadir el recuento imputados/sin tarea a `GET /me/context` (o `forge timesheet`) en P2.5.
- **Verificación:** El resumen «N imputados solos / M sin tarea» de forge setup (08:9, D31) necesita la imputación, que llega en P2.3b, y ningún endpoint de 09 devuelve ese recuento. En P1.7 no se puede entregar.

### F180 · P2.3a acepta que un manager asigne cliente a un proyecto Redmine, pero no hay endpoint para hacerlo
`docs/phases/phase-2.md:36` · P4 · omision · **corregir-doc** · API /projects

- **Evidencia:** phase-2.md:36 «API /v1/clients (alta, renombrar, archivar/recuperar)» (solo clientes); :38 «un proyecto Redmine nuevo aparece como candidato hasta que un manager le asigna cliente»; 09-api-spa.md:15 «/projects» sin verbos ni cuerpo. Tampoco tienen paquete GET /charge-codes y GET /work-items?q (mechanical.md: endpoint-only-in-09)
- **Impacto:** El criterio de aceptación no se puede cumplir sin inventar la API.
- **Propuesta:** Añadir a P2.3a `POST /v1/projects {redmineProjectId, clientId}` y `PATCH /v1/projects/{id}` (cliente, archivar) en 09; dar paquete a /charge-codes y /work-items?q o quitarlos de 09.
- **Verificación:** 09:15 lista /projects sin verbos ni cuerpo, así que no hay forma de dar de alta un proyecto asignándole cliente. P2.3a solo entrega /v1/clients, y GET /charge-codes y GET /work-items no están asignados a ningún paquete.

### F185 · La SPA de P2.4b necesita datos que no construye ningún paquete anterior
`docs/phases/phase-2.md:79` · P4 · sin-trazar · **decidir** · P2.4b backend de Tu trabajo/Ajustes

- **Evidencia:** phase-2.md:79 «titular de la semana, «Confirmar <día>» (...) hoja «Tus issues» con el trazo de sesiones de cada issue en curso y entregada y su coste»; GET /dashboards/home de P2.2 (phase-2.md:25) solo trae el gasto; las sesiones por issue están en mv_session_stats y mv_work_units (P3.4, phase-3.md:44); :79-80 contadores en GET /me; 09-api-spa.md:63 Ajustes › Cuenta «jornada y calendario laboral» sin endpoint
- **Impacto:** P2.4b tiene que inventar API y consultas que luego rehace P3.4, o deja la hoja vacía.
- **Propuesta:** Dar a P2.4b, como entregable explícito, la ampliación de GET /dashboards/home (issues de la semana con sesiones y coste, consulta directa), los contadores en GET /me y la jornada en GET /me; P3.4 la pasa a las MV.
- **Verificación:** P2.4b pinta en Tu trabajo el trazo de sesiones por issue, pero ningún paquete anterior amplía GET /dashboards/home para traerlo (P2.2 solo añade el gasto). mv_session_stats y mv_work_units llegan en P3.4.

## S4 · dominio

### F003 · attribution y usage necesitan saber si un periodo está cerrado, lo que crea un ciclo con valuation
`docs/architecture/03-domain.md:49` · P1 · contradiccion · **decidir** · periods / grafo de módulos

- **Evidencia:** 03:42 «sin ciclos»; 03:49 «attribution → usage, catalog»; 03:50 «valuation → usage, pricing, attribution». Pero phase-2:46 (P2.3b) exige «respeto de periodos cerrados» y 05:95 recalcula «consumos de periodos abiertos»; 07:81 `usage_events.late_for_closed_period` lo fija la ingesta (usage → identity, pricing, 03:48) y exige leer `valuation.periods`.
- **Impacto:** P2.3b no puede consultar `isClosed` sin violar el grafo; la ingesta no puede fijar `late_for_closed_period` sin depender de valuation (ciclo usage↔valuation).
- **Propuesta:** Mover `Period` (estado open/closed) a `shared/kernel` o a un módulo `periods` sin dependencias, o calcular `late_for_closed_period` en valuation al valorar en vez de en la ingesta.
- **Verificación:** 03:48-50 dibuja usage→identity,pricing y attribution→usage,catalog. Pero phase-2.md:46 exige «respeto de periodos cerrados» y 07:81 late_for_closed_period necesita valuation.periods/isClosed (03:62). Ninguno de los dos módulos depende de valuation, y añadir esa dependencia crearía un ciclo (valuation→attribution). El grafo no lo resuelve en ningún sitio.

### F004 · El contexto activo tiene tabla y endpoints pero no agregado ni operación pública en attribution
`docs/architecture/03-domain.md:61` · P1 · omision · **corregir-doc** · active_contexts

- **Evidencia:** 07:106 `attribution.active_contexts`; 09:14 `POST/DELETE /me/active-context`; 03:61 attribution: agregados «`Attribution`, `ManualAssignment`», API «attributionsFor, unresolvedFor, assign, confirmDay, reopenDay». P2.4a (phase-2:69) lo pone en la API de timesheets.
- **Impacto:** timesheets (P2.4a) tendría que escribir en el esquema attribution sin operación pública; no hay invariantes del agregado (solape de dos contextos, `until`, `device_id`).
- **Propuesta:** Añadir `ActiveContext` como agregado de attribution con `setActiveContext(person, target, until)` / `clearActiveContext(person)` y la regla de solape (el nuevo cierra el anterior).
- **Verificación:** 03:61 publica solo attributionsFor, unresolvedFor, assign, confirmDay y reopenDay. Pero 07:106 active_contexts está en el esquema attribution y 09:14 expone POST/DELETE /me/active-context. Ningún agregado ni operación del módulo lo gestiona. Según phase-2.md:69 lo implementa P2.4a (timesheets), que no es el dueño del esquema.

### F006 · Sustitución por parserRev y colisión de eventId sin acotar a la persona
`docs/architecture/03-domain.md:69` · P7 · omision · **corregir-doc** · UsageEvent (eventId, parserRev)

- **Evidencia:** 03-domain.md:69 «mismo `eventId` con `parserRev` mayor sustituye las medidas»; 07-data-model.md:69 `event_id text UNIQUE` global; 03:89 `eventId = hash(tool, sourceKey)` sin persona ni dispositivo. No se dice qué pasa si el evento existente es de otra persona.
- **Impacto:** Un cliente que envíe un `eventId` ya existente de otra persona con `parserRev` mayor sustituye sus medidas (manipulación); con un `parserRev` igual, el evento legítimo de otra persona se descarta como duplicado (p. ej. un `~/.claude` copiado entre máquinas de dos personas).
- **Propuesta:** Regla en 03 y en P1.3a: la sustitución y el duplicado solo aplican si `person_id` coincide; si no, el evento se rechaza con motivo `conflict` y se cuenta en Salud.
- **Verificación:** 07:69 event_id UNIQUE global y 03:89 hash(tool, sourceKey) sin persona. 09:9 solo comprueba que el deviceId sea de la persona del token, no que el evento ya existente sea suyo. Un parserRev mayor enviado por otra persona sustituiría medidas ajenas. Con las claves de origen actuales el riesgo de colisión es bajo, por eso baja de S2 a S4.

### F010 · Carrera entre congelar un día y un recálculo o barrido en curso
`docs/architecture/03-domain.md:132` · P2 · omision · **decidir** · attribution: confirmDay frente a recompute/resolve

- **Evidencia:** 03-domain.md:131-132 attribution.resolve (cron 5 min + ingesta) y attribution.recompute; 05-attribution.md:33 «si el uso está congelado (attributions.frozen_at), se conserva»; 05-attribution.md:97 «version se incrementa en cada recálculo». Nada sobre bloqueo o control optimista por version.
- **Impacto:** Un recompute que leyó antes del confirm puede escribir después y mover un uso ya congelado (rompe D70), o borrar frozen_at.
- **Propuesta:** Escritura condicionada (UPDATE ... WHERE version = leída AND frozen_at IS NULL) y barridos con singletonKey; documentarlo en 05 § Recálculo.
- **Verificación:** 05:33 y 05:97 (version) y 03:131-132 no dicen nada de bloqueo ni de control optimista entre confirmDay y un resolve o recompute que esté en marcha. Buscados concurren, bloqueo, lock: nada.

### F012 · Frecuencia, alcance y presupuesto de tasa de las syncs periódicas sin definir; «Sincronizar» sin endpoint
`docs/architecture/03-domain.md:135` · P5 · ambiguedad · **decidir** · catalog.syncRedmine / catalog.syncGithub

- **Evidencia:** 03-domain.md:135 «`catalog.syncRedmine` / `catalog.syncGithub` | cron + webhooks»; phase-2.md:55 «sincronización periódica de respaldo»; 04-acl.md:365 «el sync periódico es imprescindible»; 09-api-spa.md:61 ««El catálogo» con «Sincronizar» (Redmine)» y visual-direction.md:232 «la hora de la última sincronización»; grupo Catálogo de 09-api-spa.md:15 sin endpoint de sincronización. Buscado «límite de tasa|rate limit|X-RateLimit» para GitHub/Redmine: sin resultados.
- **Impacto:** El implementador no sabe cada cuánto corre cada sync, qué rango relee (todas las issues abiertas, las actualizadas desde la última, rango de `time_entries`), ni cuántas llamadas consume (GraphQL `fieldValueByName` por item, `GET /pulls/{n}` y `/reviews` por PR) frente al límite de la instalación de la App. El botón «Sincronizar» y la hora de la última sync no tienen endpoint ni columna.
- **Propuesta:** Definir cron (p. ej. Redmine cada hora, GitHub cada 30 min incremental por `updated_at`/`since`), rango de `time_entries` (mes abierto + anterior), respeto de `X-RateLimit-*`/`Retry-After`, `POST /v1/catalog/sync` (manager) y un registro de última sync (como `sweep_runs`).
- **Verificación:** 03:135 «cron + webhooks» sin periodo ni alcance. No hay presupuesto de rate limit para GitHub ni Redmine (10:13 solo trata la ingesta propia). El botón «Sincronizar» (09:61, visual-direction:232) no tiene endpoint en 09:15.

### F014 · Ningún timeout ni política de reintentos definidos para Redmine, GitHub, models.dev, BCE, Keycloak ni CLI→API
`docs/architecture/03-domain.md:138` · P5 · omision · **decidir** · Clientes HTTP externos: timeouts y reintentos

- **Evidencia:** 03-domain.md:138 «con reintentos y reconciliación (D70)»; 04-acl.md:345 «si un envío falla sin respuesta, antes de reintentar busca…»; 08-cli.md:32 «backoff exponencial (máx 15 min)». Buscado «timeout|tiempo de espera|reintent|retry» en docs/: solo `busy_timeout` de SQLite y lo citado.
- **Impacto:** La reconciliación D70 depende de qué se considera «sin respuesta» (timeout). Sin número de intentos ni cuándo pasar a `failed`, pg-boss reintenta con su política por defecto o para en el primer error; un cliente sin timeout puede bloquear un worker de sync indefinidamente.
- **Propuesta:** Fijar en 04-acl § Principios un timeout por llamada (p. ej. 30 s), reintentos de pg-boss por job (p. ej. 5 con backoff) y el paso a `failed` visible en Salud; en el daemon, timeout de petición a la API.
- **Verificación:** Solo hay backoff del CLI (08:32), busy_timeout de SQLite y la reconciliación de Redmine. No hay timeouts ni política de reintentos para los clientes Redmine, GitHub, models.dev, BCE y JWKS, ni para jobs pg-boss. D94 descarta «reintentos y rate limits», pero como métrica de harness, no como esto.

### F016 · Reloj del dispositivo desfasado: el servidor no valida occurredAt
`docs/architecture/04-acl.md:66` · P7 · omision · **decidir** · occurredAt / reloj del dispositivo

- **Evidencia:** 04-acl.md:66 «`occurredAt` ni en el futuro (más de 1 h) ni anterior a 2024» (comprobación en el CLI contra el reloj del propio dispositivo, que también fecha la fuente); en 09:9 y P1.3a no hay validación de `occurredAt` en el servidor frente a su reloj ni frente a `ingested_at`.
- **Impacto:** Un dispositivo con la fecha mal puesta (año o mes erróneo) envía usos a periodos futuros o a meses cerrados (generando ajustes D55), y aparecen días «sin confirmar» en el futuro.
- **Propuesta:** El servidor rechaza (motivo `clock`) eventos con `occurredAt` > ahora + 1 h y el heartbeat envía la hora del dispositivo; Salud muestra el desfase si supera 5 min.
- **Verificación:** La única validación es la del CLI (04:66), contra el reloj del mismo dispositivo. 09:9 y phase-1 no validan occurredAt frente al reloj del servidor ni a ingested_at. Un reloj desfasado cambia el día, el periodo y el FX.

### F017 · Fichero que encoge, se borra o se sustituye: el cursor por offset no tiene regla
`docs/architecture/04-acl.md:94` · P5 · omision · **corregir-doc** · Cursores por fichero (Claude Code, VS Code)

- **Evidencia:** 04-acl.md:94 «el cursor por fichero/offset avanza solo hasta el último `\n`»; 04-acl.md:179 truncado de VS Code por Forge; 04-acl.md:131 la regla de «BD recreada» existe solo para Copilot CLI. Buscado «inodo|encoge|offset mayor|recreado» para JSONL/OTEL: sin resultados.
- **Impacto:** Si un transcript se reescribe (p. ej. el harness compacta o reescribe el fichero) o la persona borra el fichero OTEL de VS Code, el offset guardado supera el tamaño: según la implementación se salta lo nuevo (pérdida) o se relee todo (cubierto por el dedupe, pero no dicho).
- **Propuesta:** Guardar tamaño e identidad del fichero (inodo/ctime) con el offset; si el tamaño < offset o cambia la identidad, releer desde 0 y confiar en el dedupe por `eventId`.
- **Verificación:** 04:94 solo dice que el cursor por offset avanza hasta el último \n. No hay regla para un fichero que encoge, se borra o se sustituye: la poda de Claude Code (cleanupPeriodDays), el reinicio del cursor de VS Code tras el truncado propio o un truncado externo. Solo Copilot CLI tiene la regla de «BD recreada» (04:131).

### F018 · El servidor calcula el % de Claude Code con la ventana de models.dev; la statusline usa la ventana real
`docs/architecture/04-acl.md:111` · P6 · ambiguedad · **aceptar-riesgo** · % de contexto en Claude Code

- **Evidencia:** 04-acl.md:111 «contextLimit | Nulo: el transcript no lo trae (el servidor usa models.context_window, D107)»; 08-cli.md:15 «Si context_window.used_percentage ≥ 70 %»; telemetry-feasibility.md:122 la statusline trae `context_window.{used_percentage, context_window_size…}`.
- **Impacto:** Con modelos que tienen modo de contexto ampliado, la ventana de models.dev y la de la sesión pueden diferir: la statusline dice 78 % mientras el servidor calcula 16 % y R1 no salta (el mismo fallo que I12 arregló para Copilot).
- **Propuesta:** Comprobar en P1.4 si el transcript o el nombre del modelo distinguen el modo ampliado; si no, aceptar y documentar el desfase, o que la statusline guarde `context_window_size` por sesión en `~/forge/state` y el recolector lo use como contextLimit.
- **Verificación:** 04:111 deja contextLimit nulo en Claude Code y el servidor usa models.context_window. La statusline (08:15) usa context_window real del JSON. Con variantes de 1M de contexto sobre el mismo model.raw, el % del servidor (sesión con contexto alto, D106) y el de la statusline divergen.

### F019 · La tabla de traducción de VS Code no dice de dónde salen `occurredAt`, `tool.version` ni `durationMs`; Copilot CLI y opencode tampoco dan `tool.version`
`docs/architecture/04-acl.md:205` · P3 · omision · **corregir-doc** · VS Code occurredAt / tool.version

- **Evidencia:** 04-acl.md:205-215 (tabla Origen→Destino de VS Code) mapea modelo, tokens, rama, carpeta, sesión, eventId, initiator, effort, contextLimit, provider; no aparece `occurredAt`. Solo Claude Code mapea versión: 04-acl.md:89 «`timestamp`, `sessionId`, `cwd`, `gitBranch`, `version` | `occurredAt`, …, `tool.version`». Tablas de Copilot CLI (04-acl.md:147-160) y opencode (04-acl.md:280-291) sin `tool.version` (existe `session_v2.version`). Buscado: occurredAt, startTime, endTime, tool.version en 04.
- **Impacto:** El día de un uso de VS Code (Horas, cierre, `branchAt`) depende de si se toma el inicio o el fin del span; `tool.version` por evento queda a criterio de cada recolector (versión instalada hoy frente a la de la llamada en el backfill).
- **Propuesta:** Fijar `occurredAt` = `endTime` del span `chat` y `durationMs` = end − start; `tool.version` = versión detectada por `Detect()` en el momento de la lectura salvo que la fuente la guarde (Claude Code `version`, opencode `session_v2.version`).
- **Verificación:** La tabla de VS Code (04:205-215) no mapea occurredAt (¿startTime o endTime?, 04:182), durationMs ni tool.version. Copilot CLI y opencode tampoco mapean tool.version, aunque Detect (04:37) devuelve la versión y 03:92 dice que «cada daemon traduce la suya», lo que lo cubre en parte. Es un hueco de detalle de la ACL más que del contrato: baja a S4.

### F021 · `doctor` lee la configuración global de opencode sin ruta ni lista blanca, y puede contener claves de API
`docs/architecture/04-acl.md:299` · P5 · omision · **corregir-doc** · opencode: configuración global

- **Evidencia:** 04-acl.md:299 «la máquina tenga los precios en la configuración global de opencode (`provider.litellm.models.<m>.cost`)»; 08-cli.md:17 «aviso si algún modelo del proveedor `litellm` no tiene precio (`cost`) en la configuración global de opencode»; 04-acl.md:13 la lista blanca se define para «fuentes locales de los harnesses» de consumo.
- **Impacto:** No se dice qué fichero se abre (`~/.config/opencode/opencode.json(c)`, variables, config de proyecto) ni que solo se leen `provider.litellm.models.*.cost`; la config de opencode puede llevar `apiKey` del proveedor, y un struct genérico o un log de error podría volcarla.
- **Propuesta:** Añadir en 04-acl § opencode la ruta (y precedencia) del fichero y la lista blanca: solo claves de modelo y `cost` bajo `provider.litellm`, nunca `options`/`apiKey`, con test de fixture.
- **Verificación:** 04:299 y 08:17 nombran la ruta lógica provider.litellm.models.<m>.cost pero no el fichero de configuración global de opencode. Tampoco dicen que doctor solo lee esas claves, y ese fichero puede contener apiKey. El principio 7 (04:13) habla de recolectores, no de doctor.

### F022 · Se acepta la clave de otro usuario Redmine y cambiar de usuario rompe las entradas ya enviadas
`docs/architecture/04-acl.md:335` · P7 · omision · **decidir** · persons.redmine_user_id

- **Evidencia:** 04-acl.md:335 `GET /users/current.json` «Al guardar la clave: la valida y fija el usuario Redmine de la persona»; 07-data-model.md:11 `redmine_user_id NULL UNIQUE`. No hay comprobación de que el usuario Redmine corresponda a la persona de Keycloak (p. ej. por email/login) ni regla para un cambio de `redmine_user_id`; 04:345 la reconciliación actualiza o borra «solo las entradas que creó» con la clave actual.
- **Impacto:** Una persona puede pegar la clave de un compañero y enviar horas a su nombre (suplantación); si alguien cambia de usuario Redmine, el `PUT`/`DELETE` al reabrir un día antiguo falla con la clave nueva y `project_time_entries.person_id` deja de casar.
- **Propuesta:** Al guardar la clave, exigir que el email/login de `/users/current.json` coincida con el de Keycloak (o avisar y pedir confirmación a un manager); si `redmine_user_id` cambia con entradas exportadas, bloquear el cambio o marcar esas entradas como no reconciliables.
- **Verificación:** 04:335 fija redmine_user_id con /users/current.json sin cotejarlo con el email o login de Keycloak. No hay regla para un cambio de usuario Redmine con entradas ya exportadas. 07:11 UNIQUE solo impide que dos personas usen la misma. Es lógica de dominio, no de contrato API: baja a S4.

### F026 · Paginación de las APIs externas sin definir; con Redmine provoca borrados falsos
`docs/architecture/04-acl.md:340` · P5 · omision · **corregir-doc** · Redmine/GitHub: paginación

- **Evidencia:** 04-acl.md:336-340 «GET /projects.json», «GET /issues.json?project_id=…», «GET /time_entries.json?project_id=…&from&to … entradas desaparecidas → `deleted_at`». Buscado «pagina|offset|limit=|per_page|total_count|after:» en docs/: solo 09-api-spa.md:5 (paginación de la API propia).
- **Impacto:** Redmine devuelve 25 registros por defecto (máx. 100) y GitHub pagina listados y GraphQL. Un implementador que lea una sola página pierde tareas y horas, y la regla «entradas desaparecidas → deleted_at» marcaría como borradas las de páginas no leídas o las de una sync interrumpida a mitad (fallo parcial), dando una cifra parcial que D52 prohíbe.
- **Propuesta:** Indicar en 04-acl § Redmine y § GitHub que todo listado se recorre entero (`offset/limit=100` con `total_count`; `per_page=100`/cursor GraphQL) y que solo se marca `deleted_at` si la sync del rango terminó completa.
- **Verificación:** No se define paginación para Redmine (limit/offset/total_count, máx. 100 por página) ni para GitHub. Con 04:340 («entradas desaparecidas → deleted_at»), una lectura incompleta marca como borradas entradas reales. Buscados pagina, offset, per_page, total_count: solo la API propia (09:5).

### F027 · No se dice cómo se descubre a tiempo el vínculo rama→issue: el webhook `create` no lo trae
`docs/architecture/04-acl.md:354` · P5 · ambiguedad · **decidir** · GitHub: ramas vinculadas

- **Evidencia:** 04-acl.md:354 «Rama vinculada a issue (`linkedBranches` GraphQL) | `WorkItem.branches[]` — vínculo oficial»; 04-acl.md:349 webhook «`create` (rama)»; phase-2.md:56 «ramas vinculadas (`linkedBranches`, con fecha de creación de la rama)».
- **Impacto:** El payload de `create` solo trae el nombre de la rama; el vínculo está en `Issue.linkedBranches`, así que encontrar la issue exige recorrer las issues abiertas del repo (o esperar al sync periódico, de frecuencia sin definir). Mientras tanto los usos de ramas sin número en el nombre quedan «Sin tarea».
- **Propuesta:** Al recibir `create`, consultar `linkedBranches` de las issues abiertas del repo actualizadas recientemente (o todas, paginando) y, si no casa, dejarlo al sync; documentar la latencia esperada.
- **Verificación:** El webhook create (04:349) no trae el vínculo con la issue. linkedBranches solo sale por GraphQL en el sync periódico (phase-2:56), cuya frecuencia no está definida (ver F012). No se dice cuánto tarda en resolverse una rama vinculada nueva.

### F029 · `valid_from` de un cambio detectado tarde y modelos o proveedores que desaparecen de models.dev sin regla
`docs/architecture/04-acl.md:372` · P5 · ambiguedad · **aceptar-riesgo** · models.dev: fecha de vigencia y desapariciones

- **Evidencia:** 04-acl.md:372 «Solo se inserta versión nueva si cambia algún componente»; 06-valuation.md:26 «diaria; solo inserta si cambia»; 06-valuation.md:34 seed `fallback_price_provider` «Copilot → `github-copilot`, LiteLLM → `tensorx`» como cadenas de models.dev.
- **Impacto:** Si el job falla varios días, el cambio de precio entra con la fecha de la sync y no la del cambio (aceptable, pero no dicho). Si models.dev quita un modelo o renombra la clave de proveedor (`github-copilot`, `tensorx`), no se sabe si la última versión sigue vigente o si los usos pasan a `unpriced`, y la cadena sembrada deja de casar sin avisar.
- **Propuesta:** Documentar: `valid_from` = fecha de la sync que detecta el cambio; un modelo ausente conserva su última versión; un `fallback_price_provider`/`api_price_provider` que no existe en el snapshot se avisa en Salud.
- **Verificación:** 04:372 y 06:26 no dicen qué valid_from lleva una versión detectada con días de retraso (servidor parado). Tampoco qué pasa si un modelo o proveedor (p. ej. github-copilot, tensorx del seed, 06:34) desaparece de models.dev.

### F032 · Las horas pendientes por falta de clave no tienen disparador de envío
`docs/architecture/05-attribution.md:78` · P1 · omision · **corregir-doc** · time_entry_exports

- **Evidencia:** 05:78 «Sin clave Redmine configurada, el día se confirma igual y las horas quedan pendientes de envío»; 03:138 `timesheets.export` lo emite solo «timesheets (confirmar/reabrir día)».
- **Impacto:** Al guardar la clave después (PUT credentials, P2.3a), las entradas `pending` nunca salen salvo reabrir y reconfirmar cada día.
- **Propuesta:** Al guardar la clave (y en un cron) lanzar `timesheets.export` para las filas `pending`/`failed` de la persona.
- **Verificación:** 05:78 deja las horas pendientes sin clave, pero 03:138 timesheets.export solo lo emite confirmar o reabrir. Nada lo dispara al guardar la clave (PUT /me/credentials/redmine).

### F033 · Clave Redmine revocada o regenerada y horas pendientes al añadir la clave: comportamiento no definido
`docs/architecture/05-attribution.md:78` · P5 · omision · **decidir** · Redmine: ciclo de vida de la clave personal

- **Evidencia:** 05-attribution.md:78 «Sin clave Redmine configurada, el día se confirma igual y las horas quedan pendientes de envío, con aviso»; 09-api-spa.md:12 contador «falta de clave Redmine»; visual-direction.md:252 solo el caso sin clave; D52 (decisions.md:141) «con la clave de cualquier miembro». Buscado «clave (inválida|revocada|caducada)|401|regenera» en docs/: sin resultados.
- **Impacto:** Si la persona regenera su clave en Redmine (es una acción de un clic), todos sus envíos fallan con 401 y la sync de horas del proyecto que usa esa clave también; la persona no lo ve (el contador solo cuenta «falta de clave») y Salud lo muestra como trabajo fallido genérico. No se dice si al guardar la clave después se envían los días confirmados pendientes, ni si la sync D52 prueba la clave de otro miembro.
- **Propuesta:** Al recibir 401, marcar la credencial como inválida (columna `invalid_at`), contarla como «falta de clave» en `GET /me` y Ajustes; al guardar una clave válida, encolar `timesheets.export` de los días pendientes; en D52 probar la siguiente clave de miembro.
- **Verificación:** Se solapa con F032 en las horas pendientes al añadir la clave. Lo distinto: no hay regla para una clave revocada o regenerada (401) ni para su efecto en la exportación y en la lectura de horas del proyecto (D52). Buscados 401, revocada, inválida: nada.

### F035 · No se define qué se puede hacer con un día sin confirmar de un mes ya cerrado
`docs/architecture/05-attribution.md:79` · P2 · omision · **decidir** · Día de «Horas» en mes cerrado

- **Evidencia:** 05-attribution.md:79 «Reabrir día (mientras el mes esté abierto)»; 05-attribution.md:81 recordatorio si algún día pasado tiene actividad sin confirmar; D50 (decisions.md:108) «se quedan imputados por rama o como Sin imputar y sin horas en Redmine». Busqué 'confirmar' + 'cerrado'/'closed' en 05, 06, 09, phase-2, phase-3: nada dice si confirm/assign/PATCH de líneas se permiten ni si se exporta a Redmine en un mes cerrado.
- **Impacto:** O se exportan horas de un mes ya facturado, o el recordatorio y el contador de Horas avisan para siempre de días que no se pueden confirmar.
- **Propuesta:** Con el mes cerrado, confirm/assign/PATCH responden 409 y esos días salen del recordatorio y del contador; quedan como «Sin imputar».
- **Verificación:** 05:79 solo restringe reabrir con el mes cerrado. No se dice si confirm, assign o PATCH se permiten en un día sin confirmar de un mes ya cerrado, ni si se exporta a Redmine. D50 sugiere que quedan sin horas, pero no lo prohíbe.

### F036 · Carrera entre un export en vuelo y reabrir/reconfirmar el día
`docs/architecture/05-attribution.md:79` · P2 · omision · **decidir** · timesheets.export frente a reopen/reconfirm

- **Evidencia:** 05-attribution.md:79 «Reabrir día ... al reconfirmar, Forge corrige o borra en Redmine solo sus propias entradas»; 04-acl.md:345 reconciliación solo para «envío falla sin respuesta». Busqué 'en vuelo', 'concurren', 'bloqueo', 'singleton' asociados a timesheets.export: nada.
- **Impacto:** Reconfirmar mientras el primer POST se reintenta puede crear dos entradas o borrar la equivocada.
- **Propuesta:** timesheets.export serializado por (persona, día) (singletonKey de pg-boss) y siempre trabaja contra el estado actual de las líneas, no contra un payload del momento de confirmar.
- **Verificación:** La reconciliación (04:345) solo cubre el fallo sin respuesta. No se trata un export en vuelo mientras se reabre y reconfirma el día (serialización por persona-día o singleton del job).

### F037 · Usos nuevos, asignar y editar horas en un día ya confirmado no tienen efecto definido
`docs/architecture/05-attribution.md:80` · P2 · ambiguedad · **decidir** · Día confirmado: eventos tardíos y ediciones

- **Evidencia:** 05-attribution.md:80 «Usos nuevos tras confirmar ... se imputan con normalidad pero no cambian las horas enviadas»; 03-domain.md:79 invariante 10 «los usos de un día confirmado no cambian de destino»; 05-attribution.md:33 paso 0 solo mira attributions.frozen_at; 09-api-spa.md:13 assign y PATCH lines sin restricción por estado; 05-attribution.md:79 «descongela y recalcula» sin decir qué pasa con minutes_final.
- **Impacto:** Un uso nuevo puede quedar «Sin tarea» dentro de un día confirmado sin camino para asignarlo salvo reabrir; no se sabe si assign/PATCH en día confirmado devuelven error; al reabrir se pierden o no las horas editadas.
- **Propuesta:** Usos nuevos: no congelados y asignables sin reabrir (no tocan horas enviadas); PATCH de líneas y assign de usos congelados en día confirmado → 409; al reabrir se conservan minutes_final de las líneas que siguen existiendo.
- **Verificación:** 05:80 cubre los usos nuevos, pero no se dice si assign o PATCH /lines se permiten en un día confirmado (09:13 no lo restringe). Tampoco si un uso nuevo de ese día queda congelado al llegar (el paso 0 mira frozen_at) ni qué pasa con minutes_final al reabrir y recalcular.

### F038 · Ventanas que cruzan medianoche, y conflicto entre el mínimo de 0,25 h por línea y el tope del día
`docs/architecture/05-attribution.md:86` · P6 · ambiguedad · **decidir** · Horas sugeridas

- **Evidencia:** 05-attribution.md:86 «Ventanas de actividad por persona-día… Duración = último uso − primer uso + 15 min»; 05:88 «Redondeo por línea al 0,25 h más cercano, mínimo 0,25 h si la línea tiene usos. El total del día no supera el tiempo real de actividad (salvo redondeo)»; phase-2.md:70 «alternar entre dos tareas no suma más que el tiempo real».
- **Impacto:** Una ventana 23:50–00:20 (Madrid) no se sabe si se parte ni a qué día va el +15 min; cinco tareas con un uso cada una en una sola ventana de 15 min suman 1,25 h frente a 0,25 h reales, y el test de aceptación no dice cuánto «salvo redondeo» se tolera.
- **Propuesta:** Partir las ventanas en la medianoche de Madrid; repartir con el método del mayor resto en múltiplos de 0,25 h y aplicar el mínimo de 0,25 h solo si cabe en el tope del día redondeado hacia arriba.
- **Verificación:** Lo del mínimo de 0,25 h frente al tope está admitido en 05:88 («salvo redondeo»), así que esa parte se refuta. Sigue en pie que no se define cómo se parte una ventana que cruza medianoche (día Europe/Madrid).

### F039 · «Lo ya imputado en Redmine» incluye las entradas [Forge] del propio día; «Te faltan» no tiene regla
`docs/architecture/05-attribution.md:90` · P6 · ambiguedad · **corregir-doc** · Aviso de jornada

- **Evidencia:** 05-attribution.md:90 «Aviso si la suma del día más lo ya imputado en Redmine supera la jornada»; 04-acl.md:339 `GET /time_entries.json?user_id=me&from&to` | horas ya imputadas (aviso de jornada); 05:72 y visual-direction.md:189 «Te faltan 1 h 00 para tu jornada de 8 h 30».
- **Impacto:** Al reabrir un día ya enviado, sus entradas [Forge] se suman otra vez a las sugeridas y el aviso salta de forma falsa; el mensaje de horas que faltan (por debajo de la jornada) no tiene definición en 05 ni en 11.
- **Propuesta:** Excluir del «ya imputado» las entradas marcadas [Forge] del mismo día y persona; definir el aviso en ambos sentidos (faltan / sobran = jornada − (sugeridas + resto de Redmine)) en 05 y en 11 § 8.
- **Verificación:** 05:90 y 04:339 no dicen si «lo ya imputado en Redmine» excluye las entradas [Forge] del propio día, que se contarían dos veces al reabrir o reconfirmar. «Te faltan X» (05:72) no tiene fórmula.

### F041 · Dos PRs con la misma rama head se solapan, y la ventana de una PR reabierta no está definida
`docs/architecture/05-attribution.md:107` · P6 · ambiguedad · **corregir-doc** · Coste por PR · ventana

- **Evidencia:** 05-attribution.md:107 «los consumos en su rama head (repo, branch) desde la creación de la rama… hasta el merge o cierre»; 05:109 «Cada uso cuenta una sola vez aunque entre por las dos vías».
- **Impacto:** Si se cierra una PR y se abre otra desde la misma rama, la segunda vuelve a sumar todo el uso de la rama desde su creación (contado dos veces entre PRs); si una PR cerrada se reabre, no se sabe si la ventana se amplía.
- **Propuesta:** Ventana de una PR = desde max(creación de la rama, cierre de la PR anterior con la misma head) hasta su merge/cierre; reabrir = la ventana termina en el último merge/cierre.
- **Verificación:** 05:107-109 deduplica entre las dos vías de una misma PR, pero no entre dos PRs con la misma head (p. ej. una cerrada y otra nueva). Tampoco define la ventana de una PR reabierta.

### F044 · No se define qué tokens forman «el prompt» que supera los 200k ni a qué tokens se aplica el precio alto
`docs/architecture/06-valuation.md:50` · P6 · ambiguedad · **corregir-doc** · tokensCost tiers / context_over_200k

- **Evidencia:** 06-valuation.md:50 «aplicar context_over_200k/tiers si el prompt los supera»; 03-domain.md:118 input excluye la caché; 07-data-model.md:98 `over_200k jsonb NULL, tiers jsonb NULL` sin estructura.
- **Impacto:** Si se compara solo `tokens.input` (sin caché) casi nunca se supera el umbral y la tarifa API de las sesiones largas sale baja; si se aplica solo al exceso o a todo el uso, el resultado cambia. Tampoco está la forma de los jsonb.
- **Propuesta:** Definir prompt = input + cacheRead + cacheWrite5m + cacheWrite1h; al superarlo, todos los componentes de esa llamada usan el precio del tramo (como Anthropic); documentar la forma de over_200k/tiers copiando la de models.dev.
- **Verificación:** 06:50 «si el prompt los supera» no define el prompt (¿input + cacheRead + cacheWrite?, en 03:118 input excluye la caché). Tampoco a qué componentes se aplica el precio alto, y over_200k/tiers no tienen estructura (07:98).

### F045 · El uso de hoy antes de que el BCE publique (≈16:00 CET) no tiene regla de FX
`docs/architecture/06-valuation.md:67` · P5 · ambiguedad · **decidir** · BCE: tipo del día en curso

- **Evidencia:** 06-valuation.md:67 «Consumos: FX del día de `occurredAt` (Europe/Madrid)»; 04-acl.md:373 «Fines de semana/festivos: último valor publicado»; 03-domain.md:134 «`pricing.snapshot` | cron diario» sin hora; 06-valuation.md:61 «El coste de un uso es estable desde que se valora».
- **Impacto:** Los usos de hoy (statusline, «Horas», Tu trabajo) no tienen FX hasta la publicación o hasta que corra el cron: o quedan sin valorar todo el día, o se valoran con el de ayer y luego cambian, contradiciendo la estabilidad del coste. La hora del cron decide el resultado.
- **Propuesta:** Valorar con el último FX publicado ≤ fecha (igual que fines de semana) y fijar la hora del cron después de la publicación; documentar si la llegada del FX del día revalora (en mes abierto) o no.
- **Verificación:** 06:67 FX del día de occurredAt y 04:373 «último valor publicado» solo para fines de semana y festivos. No se dice qué se usa para el uso de hoy antes de que el BCE publique, ni si se revalora al llegar (03:133 no lista un FX nuevo como disparador). Además 06:61 dice que el coste es estable.

### F047 · Carrera entre cerrar el periodo y usos o valoraciones que llegan durante el cierre
`docs/architecture/06-valuation.md:73` · P2 · omision · **decidir** · closePeriod frente a ingesta y barridos

- **Evidencia:** 06-valuation.md:72 checklist «consumos sin valorar = 0»; 06-valuation.md:73 «materializa period_snapshots ... y marca el periodo closed»; 07-data-model.md:81 «late_for_closed_period bool». No se dice cómo se fija el instante del cierre frente a una ingesta o un valuation.value concurrente ni cuándo se pone late_for_closed_period.
- **Impacto:** Un uso que entra entre el checklist y la marca closed puede quedar fuera del snapshot y no salir como ajuste, o sin valorar en un mes cerrado.
- **Propuesta:** closePeriod en una transacción que bloquea la fila del periodo; la ingesta lee el estado con la misma fila; los ajustes se calculan siempre como recalculado − snapshot − publicados, sin depender del flag.
- **Verificación:** 06:72-73 no fija el instante del cierre frente a una ingesta o un valuation.value concurrentes. Nadie define quién ni cuándo pone late_for_closed_period (07:81), relacionado con F003.

### F048 · La fórmula del ajuste recoge cambios de catálogo, no fija su granularidad y diverge de D55
`docs/architecture/06-valuation.md:74` · P6 · ambiguedad · **decidir** · Ajustes de meses anteriores

- **Evidencia:** 06-valuation.md:74 «(mes cerrado recalculado con los tardíos) − (su snapshot) − (ajustes de ese mes ya publicados…)» «por proyecto»; decisions.md:115 (D55) solo «(mes cerrado recalculado con los tardíos) − (snapshot)»; 07-data-model.md:129-132 period_snapshots con `adjusts_period` y dimensiones persona/cliente/proyecto/partida/work item/suscripción/modelo/herramienta; 06:75 recierre «versión +1».
- **Impacto:** Si una tarea se mueve de proyecto o un proyecto de cliente, el «recalculado» del mes cerrado mueve importes de eventos no tardíos y aparecen ajustes espurios; no se sabe qué dimensiones lleva la fila de ajuste; al recerrar el último mes no se aclara si sus propias filas de ajuste cuentan como «ya publicadas».
- **Propuesta:** Calcular el ajuste solo sobre eventos con late_for_closed_period o measures_replaced_at posteriores al cierre (Σ valor actual − valor en el snapshot de esos eventos), con las mismas dimensiones que el snapshot; al recerrar, excluir las filas de ajuste del propio snapshot que se reemplaza. Alinear D55 con 06.
- **Verificación:** 06:74 refina D55 (resta los ajustes ya publicados), lo que es coherente y no contradictorio. Lo que sigue en pie: dice «por proyecto» mientras period_snapshots tiene dimensiones de persona, tarea, modelo… (07:129-132), y no aclara si «recalculado» recoge cambios de vínculos o precios, cosa que el invariante 7 prohíbe para periodos cerrados.

### F049 · Faltan guardas del cierre: orden de meses, mes en curso, cierre repetido y creación de la fila
`docs/architecture/06-valuation.md:75` · P2 · omision · **decidir** · periods

- **Evidencia:** 07-data-model.md:128 «periods(period PRIMARY KEY, status /*open|closed*/ ...)»; 06-valuation.md:73 «closePeriod(YYYY-MM) (manager)»; 06-valuation.md:75 reapertura «solo del último mes cerrado». Busqué 'orden', 'mes anterior abierto', 'mes en curso', '409' para cierres: nada.
- **Impacto:** Cerrar diciembre con noviembre abierto rompe «último cerrado» y el cálculo de ajustes; cerrar el mes en curso congela un mes con uso aún por llegar; dos managers cierran a la vez.
- **Propuesta:** Solo se cierra un mes terminado y con el anterior cerrado (o el primero); cerrar uno cerrado → 409; la fila se crea al primer uso del mes o al cerrar.
- **Verificación:** No hay guardas para cerrar meses fuera de orden, cerrar el mes en curso o cerrar dos veces (409), ni se dice quién crea la fila de periods (07:128). Solo la reapertura está acotada (06:75).

### F051 · No se define dónde ni cuándo se redondean importes (por evento o por agregado)
`docs/architecture/07-data-model.md:3` · P6 · omision · **decidir** · Redondeo del dinero

- **Evidencia:** 07-data-model.md:3 «Importes en numeric(18,6)»; 06-valuation.md:61 coste de tarea = Σ coste de los usos; phase-3.md:26 «la suma de Proyectos de un mes cuadra con Σ coste de los usos imputados». Busqué 'redonde', 'decimal', 'céntimo', 'round': solo aparece en horas (0,25 h) y en «veces lo normal».
- **Impacto:** El informe de cliente, el comentario de la PR, «Horas» y el snapshot pueden sumar céntimos distintos según se redondee cada línea o el total; el test «cuadra» no es verificable y el Excel puede no sumar lo que dice el total.
- **Propuesta:** Guardar y sumar sin redondear (numeric 18,6); redondear a 2 decimales solo al presentar cada cifra; en informes, el total es el redondeo de la suma exacta (no la suma de líneas redondeadas) y se documenta.
- **Verificación:** Solo se fija numeric(18,6) (07:3). No se dice dónde se redondea a céntimos (por evento o por agregado), lo que afecta a que «Proyectos cuadra con Σ usos» (phase-3:26) y a los informes. Buscados redonde, céntimo, round: solo horas.

### F055 · Las peticiones de relectura no caducan, no se cancelan y no tienen estado de fallo
`docs/architecture/07-data-model.md:22` · P2 · omision · **decidir** · resync_request_devices

- **Evidencia:** 07-data-model.md:22-25 «delivered_at NULL, done_at NULL ... la respuesta del heartbeat lleva las pendientes y el siguiente heartbeat las confirma»; 08-cli.md:53 state.db sin tabla de peticiones ejecutadas; phase-1.md:91 «se ejecuta una sola vez». Busqué 'cancelar', 'caduc', 'falla' para relecturas: nada.
- **Impacto:** Un dispositivo que no vuelve deja «0 de N» para siempre en Salud; sin guardar en local qué peticiones ya ejecutó, el daemon las repite si se pierde la confirmación; un fallo (recolector en pausa durante la relectura) se confirma como hecho.
- **Propuesta:** Tabla resync_done en state.db; estado failed con motivo en el heartbeat; las de dispositivos revocados o sin heartbeat > N días no cuentan en el avance; cancelar desde Salud.
- **Verificación:** 07:20-25 resync_request_devices solo tiene delivered_at y done_at: no hay caducidad, cancelación, estado de fallo ni registro local de peticiones ejecutadas (08:53). Buscados cancelar, caduc, falla: nada.

### F056 · Proyectos sin flujo de archivo y candidatos de Redmine sin estado descartado
`docs/architecture/07-data-model.md:34` · P2 · omision · **decidir** · Proyecto, cliente y candidato Redmine

- **Evidencia:** 07-data-model.md:34 «projects(... archived_at)»; decisions.md:45 D86 «Solo se archiva un cliente sin proyectos»; 09-api-spa.md:15 solo clientes con «archivar/recuperar»; 04-acl.md:336 candidatos = «GET /projects.json (los visibles por la persona)»; phase-2.md:38 «aparece como candidato hasta que un manager le asigna cliente»; 04-acl.md:367 «de un proyecto sin dar de alta → no se enlaza (charge_code_error)». Busqué 'archivar proyecto', 'descartar', 'ignorar' candidato: nada.
- **Impacto:** Un cliente con proyectos nunca se puede archivar; los proyectos Redmine ajenos al área quedan para siempre en «Por decidir» y en el contador de Catálogo; no se dice si dar de alta un proyecto revalida las issues con unknown_project.
- **Propuesta:** Añadir archivar/recuperar proyecto (manager, auditado) y estado «descartado» para candidatos; al dar de alta un proyecto, revalidar los work items con unknown_project y lanzar attribution.recompute.
- **Verificación:** 07:34 projects.archived_at no tiene flujo: D86 y 09:15 solo archivan clientes. Los candidatos de Redmine no tienen estado de «descartado» y seguirían siempre en «Por decidir» (phase-2:38).

### F060 · Qué pasa con una partida que se cierra en Redmine después de enlazarla
`docs/architecture/07-data-model.md:38` · P2 · omision · **decidir** · charge_codes.status open→closed

- **Evidencia:** 07-data-model.md:38 «status /*open|closed*/»; 04-acl.md:366 «Existe, abierta y de un proyecto del catálogo → WorkItem.chargeCodeId» (solo al enlazar); phase-2.md:38 «tarea que pasa a cerrada → closed». Nada dice si se desenlaza de sus issues, si los usos siguen resolviéndose a ella, si se puede elegir en Horas, ni qué hace el export cuando Redmine rechaza imputar en una tarea cerrada.
- **Impacto:** Los usos siguen yendo a una tarea cerrada y el confirm del día falla en Redmine sin camino para la persona.
- **Propuesta:** Al cerrarse: charge_code_error = closed en sus work items, recompute (días no confirmados pasan a «Sin tarea»), fuera del selector; el export fallido por tarea cerrada se muestra en el día.
- **Verificación:** 04:366 solo valida que la tarea esté abierta al enlazar. No se dice qué pasa si se cierra después: si se desenlaza, si sigue resolviendo, si se puede elegir en «Horas» o qué hace el export si Redmine rechaza la imputación.

### F064 · El estado de la PR no está enumerado y faltan transiciones de PR reabierta e issue borrada o transferida
`docs/architecture/07-data-model.md:47` · P2 · omision · **decidir** · change_requests.state y work item borrado/transferido

- **Evidencia:** 07-data-model.md:47 «head_branch_created_at NULL, state, created_at, ready_at NULL» sin valores; 05-attribution.md:107 ventana «hasta el merge o cierre»; 07-data-model.md:40 work_items.state sin valores. Busqué 'reopened' de PR, 'transferred', 'deleted' de issue: solo issues.reopened.
- **Impacto:** Una PR cerrada y reabierta deja la ventana de coste y el comentario «final» incoherentes; una issue transferida o borrada deja imputaciones apuntando a un work item que ya no existe con ese repo#n.
- **Propuesta:** Enumerar state (open|draft|merged|closed); PR reabierta: closed_at = null y la ventana sigue; issue transferida: actualizar repository_id y ExternalRef; borrada: marcarla y conservar las imputaciones.
- **Verificación:** 07:40/47 state sin valores enumerados y no hay transición para una PR reabierta (05:107). Se solapa con F041 (PR reabierta) y con F015 (issue transferida). Lo propio es la falta de enumeración y de la issue borrada. Es más de dominio que de esquema: S4.

### F070 · Contextos activos solapados y ámbito por dispositivo sin reglas
`docs/architecture/07-data-model.md:106` · P2 · ambiguedad · **decidir** · active_contexts

- **Evidencia:** 07-data-model.md:106 «active_contexts(id, person_id, device_id NULL, ... starts_at, ends_at NULL)»; 09-api-spa.md:14 «POST /me/active-context {chargeCodeId | workItemId, until?}, DELETE /me/active-context»; 08-cli.md:13 «hasta --until o --clear».
- **Impacto:** Con dos forge use seguidos o uno por dispositivo, la resolución del paso 2 no es determinista; no se sabe si POST cierra el anterior ni a cuáles afecta DELETE.
- **Propuesta:** Como máximo uno abierto por persona (y dispositivo si se rellena): POST pone ends_at = now al anterior; DELETE cierra el abierto; device_id lo fija el CLI.
- **Verificación:** Ni 07:106, ni 05:40/49, ni 08:13, ni 09:14 dicen si un POST nuevo cierra el contexto anterior o qué pasa si se solapan. Tampoco cuándo se rellena device_id (la API no lo admite) ni qué fin tiene por defecto si no se da until.

### F074 · No se dice quién crea la fila de un periodo
`docs/architecture/07-data-model.md:128` · P1 · omision · **corregir-doc** · periods

- **Evidencia:** 07:128 `periods(period PRIMARY KEY, status /*open|closed*/, closed_at, closed_by, snapshot_version)`; 09:18 `GET /periods`; 06:73 `closePeriod` «marca el periodo closed». Buscado: alta de periodo, insert periods: nada.
- **Impacto:** `GET /periods` y `isClosed` no saben si un mes sin fila está abierto; P3.3 puede crear la fila solo al cerrar y entonces el listado de Cierre no muestra meses abiertos.
- **Propuesta:** Mes sin fila = abierto; `closePeriod` hace upsert; `GET /periods` combina filas con los meses que tienen usos.
- **Verificación:** Ningún documento dice cuándo se inserta una fila en periods (¿al primer uso del mes, al cerrar, de forma perezosa?). 06:73 solo dice que closePeriod «marca el periodo closed». GET /periods (09:18) y «Meses cerrados» dependen de esas filas.

### F078 · Ciclo de vida de las líneas del día sin definir y confirmación guardada en tres sitios
`docs/architecture/07-data-model.md:146` · P1 · ambiguedad · **decidir** · daily_timesheets / timesheet_lines / confirmed_days

- **Evidencia:** 07:144 `daily_timesheets(… status open|confirmed, confirmed_at)`; 07:118 `confirmed_days(person_id, day, confirmed_at)`; 07:112 `attributions.frozen_at /*D70: día confirmado*/`. 07:146 `timesheet_lines(id, … minutes_suggested, minutes_final NULL …)`; 09:13 `PATCH /me/timesheets/{date}/lines/{lineId}`. Buscado: cuándo se crean/borran líneas ("timesheet_lines", "lineId"): solo 07 y 09.
- **Impacto:** `lineId` obliga a persistir líneas antes de editarlas (¿GET con efectos?); tras asignar o recalcular, una línea puede quedarse sin usos o con `minutes_suggested` obsoleto; dos tablas de confirmación pueden divergir (confirmado en timesheets y no en attribution).
- **Propuesta:** Líneas calculadas al leer y persistidas solo al editar o confirmar (clave natural `(person, day, charge_code)` en el PATCH en vez de `lineId`); `confirmed_days` como única fuente y `daily_timesheets` eliminada o derivada.
- **Verificación:** Sigue en pie el ciclo de vida de timesheet_lines. 05:75-80 dice que hay una línea por tarea derivada de los usos, pero no cuándo se materializa la línea, ni qué pasa con minutes_final si los usos se reasignan y la línea queda vacía o cambia. La parte de «confirmación en tres sitios» es la de F073 y está refutada (separación por módulos).

### F079 · El export de horas (pending|sent|failed|deleted) no tiene transiciones definidas
`docs/architecture/07-data-model.md:149` · P2 · omision · **decidir** · time_entry_exports.status

- **Evidencia:** 07-data-model.md:149 «status /*pending|sent|failed|deleted*/»; 05-attribution.md:78 «el día se confirma igual y las horas quedan pendientes de envío»; 03-domain.md:138 «timesheets.export | timesheets (confirmar/reabrir día)» frente a 05-attribution.md:79 y 09-api-spa.md:13 «al reconfirmar corrige o borra»; prototipo Main.dc.html solo tiene «Confirmado y enviado a Redmine.». Busqué 'pendientes de envío', 'failed', 'reintent', '404' en todos los docs: no hay disparador del envío al guardar la clave después, ni número de reintentos ni salida de failed, ni qué pasa si el PUT/DELETE da 404 porque la persona borró la entrada en Redmine, ni cómo ve la persona un envío fallido.
- **Impacto:** Las horas confirmadas sin clave no se envían nunca; un fallo se reintenta sin fin o se abandona según quien lo implemente; la persona ve «enviado» cuando no lo está.
- **Propuesta:** Tabla de transiciones en 05 § Confirmar: confirm→pending; OK→sent; error→failed con N reintentos y backoff; PUT credentials relanza los pending/failed de la persona; 404 en PUT→recrear con POST, 404 en DELETE→deleted; reabrir no emite job. La hoja del día muestra pendiente/fallido.
- **Verificación:** 04:345 cubre la reconciliación ante un fallo sin respuesta. Siguen sin definir: qué dispara el envío pendiente cuando se guarda la clave más tarde (05:78), cuándo se sale de failed y cuántos reintentos hay, qué hacer con un 404 en PUT/DELETE y cómo ve la persona un envío fallido. Lo bajo a S4 porque es comportamiento, no esquema.

### F080 · Refresco de vistas materializadas cada 5 minutos sin estrategia
`docs/architecture/07-data-model.md:159` · P7 · ambiguedad · **corregir-doc** · Vistas materializadas

- **Evidencia:** 07-data-model.md:159 «`mv_daily_person_project`: agregado diario (materializada, refresco 5 min…)»; 07:162-163 `mv_session_stats`, `mv_work_units` sobre todo el histórico; 02-architecture.md:111 «vistas materializadas refrescadas por job (cada 5 min y al cerrar mes)». No se dice si es `REFRESH … CONCURRENTLY` (requiere índice único) ni el coste con ~4M filas/año (02:110).
- **Impacto:** Un `REFRESH` sin `CONCURRENTLY` bloquea las lecturas de los dashboards durante el refresco, y recalcular todo el histórico cada 5 min crece con los años.
- **Propuesta:** Especificar `REFRESH MATERIALIZED VIEW CONCURRENTLY` con su índice único por vista, refresco solo si hubo ingesta desde el último y una medición de duración en `sweep_runs` o en Salud.
- **Verificación:** 02:111 y 07:159 solo dan la frecuencia. No se dice si se usa REFRESH CONCURRENTLY (que necesita índice único) ni si es refresco completo frente a incremental sobre mv_session_stats y mv_work_units con todo el histórico. Es un detalle menor de implementación, pero no está.

### F081 · «El último contextLimit visto» hace que el % de llamadas pasadas cambie y no dice por qué orden
`docs/architecture/07-data-model.md:161` · P6 · no-verificable · **decidir** · Límite efectivo (v_context_limits)

- **Evidencia:** 07-data-model.md:161 `v_context_limits` (D107): último context_limit visto por (provider_raw, model_id); 11-insights.md:39 «el último contextLimit visto para el mismo proveedor y modelo».
- **Impacto:** Cuando VS Code envía un límite nuevo, el % de contexto de las sesiones de Copilot CLI ya pasadas se recalcula: las notas de semanas anteriores, las medianas y H1 cambian sin que cambie ningún dato de esas sesiones; además «último» puede ser por occurred_at o por ingested_at.
- **Propuesta:** Usar el último límite visto con occurred_at ≤ el de la llamada (por occurred_at) y, si no hay, el primero posterior; documentar que el % es reproducible para un conjunto de datos dado.
- **Verificación:** 11:39 y 07:161 dicen «el último visto» sin criterio de orden (occurred_at o ingested_at) ni fecha de referencia. Con eso, el % de llamadas pasadas (y high_context) cambia cuando llega un contextLimit nuevo.

### F082 · Horas Redmine y estimadas «por issue» cuando solo existen por tarea
`docs/architecture/07-data-model.md:163` · P1 · ambiguedad · **decidir** · mv_work_units (horas)

- **Evidencia:** 07:163 mv_work_units por work item con «horas (Forge y Redmine, estimadas)»; 11-insights:78 «Horas en Redmine | horas imputadas a la tarea frente a las estimadas | issues con estimación»; 07:39 `estimated_hours` está en `charge_codes`; 07:146 `timesheet_lines` por (persona, día, tarea), sin desglose por issue persistido.
- **Impacto:** Varias issues de la misma tarea mostrarían todas las horas y la estimación de la tarea como suyas; la medida «> 2× la estimación» y la mediana por tipo salen falseadas.
- **Propuesta:** Mostrar horas de Redmine solo cuando la tarea tiene una sola issue, o repartir las horas de Forge por issue con el mismo reparto por usos que en «Horas» y guardarlo; dejar la estimación a nivel de tarea.
- **Verificación:** estimated_hours está en charge_codes (07:39) y las horas de Redmine son por tarea (project_time_entries). mv_work_units (07:163) las pone por work item sin decir cómo se reparten cuando varias issues comparten tarea.

### F083 · «Issue entregada» exige un cierre «tras el despliegue de Forge», pero esa fecha no está configurada en ningún sitio
`docs/architecture/07-data-model.md:163` · P4 · ambiguedad · **decidir** · Fecha de despliegue (D99)

- **Evidencia:** decisions.md:196 (D99) «Cerrada con motivo completed después del despliegue de Forge»; 03-domain.md:24 «tras el despliegue de Forge»; 07-data-model.md:163 «cerrada completed tras el despliegue». Buscado «fecha de despliegue», «deploy_date» en architecture y phases: sin definición
- **Impacto:** P3.4 elige entre la fecha de instalación de la App, el primer uso o una constante, y las medianas por tipo cambian.
- **Propuesta:** Configuración del servidor `FORGE_LAUNCH_DATE` (fecha del despliegue al equipo tras P2.5), documentada en 10 § Despliegue.
- **Verificación:** Grep de «despliegue de Forge», deploy_date, deployed_at y go-live: solo aparece la frase (D99, 03:24, 07:163). No hay variable, tabla ni fecha que la fije.

### F084 · P3.2 tiene que leer los meses cerrados de period_snapshots, que crea P3.3 en paralelo y sin dependencia declarada
`docs/architecture/07-data-model.md:167` · P4 · sin-trazar · **corregir-doc** · P3.2 ↔ P3.3

- **Evidencia:** 07-data-model.md:167 «Periodos cerrados se leen de period_snapshots; abiertos de las vistas vivas»; phase-3.md:23 (P3.2) periodo «mes, mes anterior, 3 meses» y «enlace al informe de cada cliente» (/reports, P3.3); docs/phases/README.md:28 «P3.3 es independiente y puede ir en paralelo»
- **Impacto:** Proyectos muestra para meses cerrados cifras distintas a las del cierre, o queda roto el enlace al informe.
- **Propuesta:** Declarar P3.3 → P3.2 en el grafo, o decir en P3.2 que, si P3.3 no está, se leen las vistas vivas y el enlace se añade en P3.3.
- **Verificación:** El grafo del README de fases (:20-28) pone P3.3 en paralelo a P3.4→P3.2. Pero 07:167 exige leer los meses cerrados de period_snapshots (P3.3), y P3.2 enlaza a /reports (P3.3). Falta declarar esa dependencia.

### F092 · Los artefactos subidos por SSH no tienen almacenamiento persistente declarado en el despliegue
`docs/architecture/08-cli.md:102` · P5 · omision · **corregir-doc** · Servidor de descargas del CLI

- **Evidencia:** 08-cli.md:102 «subida de los artefactos al servidor por SSH …, que los sirve en `/downloads`»; 10-cross-cutting.md:51-59 docker-compose con `forge-api` «imagen server» y «Imagen única multi-stage … sirve estáticos», sin volumen ni ruta de descargas; 10-cross-cutting.md:62 despliegue «`docker compose pull && up -d`».
- **Impacto:** Si los binarios se suben a un directorio del contenedor o no montado, el siguiente despliegue del servidor los borra y `install.sh`, `forge update` y la autoactualización por `minCliVersion` fallan en todos los equipos.
- **Propuesta:** Declarar en `deploy/docker-compose.yml` un volumen (p. ej. `/srv/forge/downloads`) montado en `forge-api` y la ruta de subida del workflow `cli-v*`, y el formato de `/cli/versions`.
- **Verificación:** El compose de 10:51-59 no declara volumen ni ruta para /downloads, y el despliegue es `pull && up -d` (10:62), así que los artefactos subidos por SSH a un contenedor se perderían al recrearlo.

### F103 · SPA: almacenamiento del token y cabeceras de seguridad sin definir
`docs/architecture/09-api-spa.md:31` · P7 · omision · **corregir-doc** · SPA↔API

- **Evidencia:** 09-api-spa.md:31 «Login OIDC PKCE (`oidc-client-ts`)» sin decir dónde se guardan los tokens; busqué «CSP|Content-Security|CORS|localStorage|sessionStorage»: sin resultados. La SPA muestra títulos de issues y nombres de tareas de GitHub/Redmine (datos de terceros).
- **Impacto:** Por defecto `oidc-client-ts` usa sessionStorage; sin CSP un XSS (p. ej. en un render de título no escapado o en ECharts) roba el token de un manager.
- **Propuesta:** Fijar en 10: tokens en memoria con renovación silenciosa (o sessionStorage asumido), CSP restrictiva servida por la API, `X-Content-Type-Options`, `Referrer-Policy` y sin CORS (mismo origen).
- **Verificación:** Grep de CSP, CORS, localStorage y sessionStorage: nada. No se define dónde guarda los tokens oidc-client-ts ni las cabeceras de seguridad de la SPA.

### F105 · No se define qué issues son de una persona (Tu trabajo, Issues «Mías», «Entregaste N issues»)
`docs/architecture/09-api-spa.md:54` · P3 · ambiguedad · **decidir** · «Tus issues» / «Mías»

- **Evidencia:** 09:54 «Mías / Todo el equipo»; 11-insights.md:123 «Entregaste {N} issues por {coste}»; 11-insights.md:43 coste de la issue = todos sus usos; 07:163 mv_work_units «personas». Buscado: Mías, asignad, autor en 03/05/07/11: sin definición.
- **Impacto:** Una issue con usos de dos personas saldría en el Tu trabajo de ambas con el coste total (incluido el ajeno), o en ninguna si se usa el asignado de GitHub, que Forge no guarda (D83).
- **Propuesta:** Issue de una persona = con al menos un uso suyo imputado; en Tu trabajo mostrar el coste total de la issue y, aparte, su parte.
- **Verificación:** Ningún documento define «Mías», scope=mine, «Tus issues» ni «issues de la persona» (11:153). No se dice si es por usos propios, por asignado o por autor de la PR.

### F109 · «Coste y resultado por harness» y el filtro por herramienta no definen cómo se asigna una issue a una herramienta
`docs/architecture/09-api-spa.md:73` · P3 · ambiguedad · **decidir** · Equipo · vista 5 y filtro herramienta

- **Evidencia:** 09:73 «**Por herramienta**: coste y resultado por harness»; 09:75 «Filtros: periodo…, cliente, herramienta»; mv_work_units (07:163) no tiene herramienta; una issue puede usarse con varias herramientas.
- **Impacto:** Rondas, CI y reaperturas de una issue se contarían en todas sus herramientas o en ninguna; el filtro no sabe si incluir issues mixtas.
- **Propuesta:** Asignar cada issue a su herramienta dominante (la de más coste, como `effort_dominant`) para resultados y filtro; el coste sí se reparte por herramienta.
- **Verificación:** mv_work_units no tiene herramienta (07:163) y una issue puede mezclar harnesses. No se define cómo se reparte el resultado (rondas, CI) por herramienta ni qué incluye el filtro.

### F114 · Rotación por key_version con una sola ENCRYPTION_KEY, en variable de entorno y sin copia
`docs/architecture/10-cross-cutting.md:10` · P7 · inviable · **corregir-doc** · Cifrado de credenciales

- **Evidencia:** 10-cross-cutting.md:10 «clave maestra en variable de entorno del contenedor, rotación por `key_version`»; 10:60 una sola variable `ENCRYPTION_KEY`; 07-data-model.md:26 `credentials(… key_version …)`. Mientras, la clave privada de la App va «como secretos Docker» (10:10).
- **Impacto:** Con una única clave no se pueden descifrar las filas de la `key_version` anterior tras rotar, así que la rotación no es implementable tal cual. La clave en una variable de entorno se ve en `docker inspect`; si se pierde o no está en la copia, una restauración deja todas las claves Redmine inservibles.
- **Propuesta:** Definir un anillo de claves (`ENCRYPTION_KEYS_FILE` como secreto Docker: `{version: key}` + versión activa), un job de recifrado tras rotar y la custodia de la clave fuera de la BD, incluida en el procedimiento de copias (F23).
- **Verificación:** Rotar por key_version necesita varias claves activas a la vez, y solo existe ENCRYPTION_KEY (10:60). Falta el procedimiento: no es inviable, basta con añadir variables por versión. Lo bajo de S2 a S4.

### F117 · Instalador y auto-update verifican un SHA-256 servido por el mismo origen que el binario
`docs/architecture/10-cross-cutting.md:14` · P7 · omision · **decidir** · Instalador curl|bash y auto-update

- **Evidencia:** 10-cross-cutting.md:14 «Checksums SHA-256 del release verificados por el script; descargas solo desde el dominio Forge»; 08-cli.md:72 «Descargar la versión nueva, verificar SHA-256»; 08-cli.md:75 «si está por debajo, se actualiza solo»; 08-cli.md:102 artefactos subidos «al servidor por SSH». D64 descarta la firma de código del SO, pero no se trata la integridad del release (firma del manifiesto) frente a un servidor comprometido.
- **Impacto:** Quien comprometa el servidor (o el acceso SSH de CI) publica un binario y su SHA y, subiendo `minCliVersion`, lo instala solo en las máquinas de las 7 personas.
- **Propuesta:** Firmar el manifiesto de checksums en CI (minisign/cosign) con clave pública embebida en el CLI; `forge update` verifica la firma antes de instalar. No interfiere con D64 (no es firma de código del SO). Si se descarta, anotarlo como riesgo aceptado en 10.
- **Verificación:** El checksum se sirve desde el mismo origen que el binario (10:14, 08:72, 08:102), así que solo protege contra la corrupción, no contra un servidor comprometido. D64 descarta la firma del SO, pero no se documenta este riesgo como aceptado ni se plantea firmar el manifiesto.

### F118 · La auditoría no cubre asignaciones manuales, reaperturas de día, claves, alias ni accesos de managers al detalle ajeno
`docs/architecture/10-cross-cutting.md:15` · P7 · omision · **decidir** · audit_log

- **Evidencia:** 10-cross-cutting.md:15 «`audit_log` para cierres/reaperturas, cambios de precio por unidad, catálogo, revocaciones»; 07-data-model.md:116 `manual_assignments(usage_event_id PRIMARY KEY, … by_person_id, at)` (una reasignación sobrescribe la anterior); D70 reabrir día corrige/borra entradas en Redmine sin auditoría; `PATCH /model-aliases` (09:16) y `PUT /me/credentials/redmine` (09:12) no figuran; D92 manager abre el Tu trabajo de cualquiera sin registro.
- **Impacto:** No se puede reconstruir por qué cambió la imputación de un uso o una entrada de horas en Redmine, ni quién decidió un alias que cambió la valoración; tampoco qué manager consultó el detalle de qué persona (relevante para F8).
- **Propuesta:** Ampliar la lista de 10 §Auditoría con: asignar/reasignar, confirmar/reabrir día, guardar/quitar clave Redmine, decidir alias, pedir relectura y lectura por un manager del detalle de otra persona (`?person=`).
- **Verificación:** La lista de 10:15 no incluye asignaciones manuales (manual_assignments sobrescribe, 07:116), reaperturas de día con su borrado en Redmine, PATCH de alias, cambios de clave ni accesos de manager. Solo 03:69 añade la sustitución por parserRev. Lo bajo a S4: es una decisión de política, no de esquema.

### F121 · Sin entorno de preproducción para la GitHub App ni para Redmine
`docs/architecture/10-cross-cutting.md:49` · P7 · omision · **aceptar-riesgo** · Entornos

- **Evidencia:** 10-cross-cutting.md:49-63 solo despliegue de producción; phase-1.md:28 `docker-compose.dev.yml` (Postgres + Keycloak locales); progress.md:91 «Comprobar por API que `POST /time_entries.json` sin `activity_id`…» (en la instancia real). Busqué «staging|preproducci|entornos»: nada.
- **Impacto:** Las pruebas de webhooks, comentarios de PR y escritura de horas solo pueden hacerse contra la organización y el Redmine reales (entradas de prueba en Redmine de producción, comentarios en PRs reales).
- **Propuesta:** Aceptarlo y documentar: una segunda GitHub App de desarrollo sobre un repo de pruebas y un proyecto Redmine «Forge pruebas» para escrituras; los secretos de cada entorno separados.
- **Verificación:** Grep de staging y preproducción: nada. Solo hay docker-compose.dev con Postgres y Keycloak locales. No se dice con qué App, organización ni Redmine de prueba se valida P2.3c/P2.4a, y progress:91 prueba contra la instancia real.

### F123 · TZ=Europe/Madrid en el contenedor y zona de la sesión Postgres sin fijar
`docs/architecture/10-cross-cutting.md:60` · P7 · ambiguedad · **corregir-doc** · Zona horaria del servidor

- **Evidencia:** 10-cross-cutting.md:60 `TZ=Europe/Madrid`; AGENTS.md:66 «Fechas en UTC en almacenamiento; zona `Europe/Madrid` en presentación y para “día”»; 07-data-model.md:72 `period char(7) -- 'YYYY-MM' Europe/Madrid`. El Postgres es compartido y existente (10:56); no se fija su `TimeZone` de sesión, del que dependen `::date` y `date_trunc` en las vistas.
- **Impacto:** Una vista que haga `occurred_at::date` en la sesión UTC por defecto asigna a otro día los usos entre 00:00 y 02:00 de Madrid; el `TZ` del contenedor hace que el código Node use la hora de Madrid sin decirlo explícitamente.
- **Propuesta:** Fijar `TimeZone=UTC` en la conexión de Postgres y usar siempre `AT TIME ZONE 'Europe/Madrid'` explícito en vistas; en Node, `TZ=UTC` y conversión explícita con la zona de `Clock`/`WorkCalendar`.
- **Verificación:** 10:60 fija TZ en el contenedor, pero el Postgres es compartido (10:63) y nadie fija el TimeZone de la sesión, del que dependen ::date y date_trunc en las vistas y en period.

### F124 · Migraciones al arrancar, solo hacia delante, sin estrategia de marcha atrás
`docs/architecture/10-cross-cutting.md:61` · P7 · omision · **decidir** · Migraciones y despliegue

- **Evidencia:** 10-cross-cutting.md:61 «Migraciones al arrancar `forge-api` (bloqueo advisory…)»; 07-data-model.md:3 «Migraciones con Drizzle Kit, solo hacia delante»; 10:62 despliegue `docker compose pull && up -d`. Busqué «rollback|marcha atrás|downgrade»: sin resultados. `forge-worker` arranca de la misma imagen sin orden respecto a la API.
- **Impacto:** Si un despliegue falla tras migrar, volver a la imagen anterior puede no funcionar con el esquema nuevo; durante el despliegue un worker viejo puede correr contra el esquema nuevo (o al revés).
- **Propuesta:** Regla en 10: migraciones compatibles con la versión anterior (expandir/contraer en dos despliegues), el worker espera a que la API haya migrado (comprobación de versión de esquema al arrancar) y la vuelta atrás es redesplegar el tag anterior, posible gracias a esa compatibilidad.
- **Verificación:** Las migraciones solo hacia delante son una decisión (AGENTS, 07:3), pero falta la estrategia: cambios compatibles (expand/contract) para poder volver a la imagen anterior, y el orden entre forge-worker y las migraciones que lanza forge-api con la misma imagen. Lo bajo a S4.

### F125 · Copias de seguridad y restauración sin RPO/RTO ni procedimiento
`docs/architecture/10-cross-cutting.md:63` · P7 · omision · **decidir** · Copias y restauración

- **Evidencia:** 10-cross-cutting.md:63 «Backups: verificar que incluyen la BD `forge`» (única mención; marcador abierto en mechanical.md:349); 08-cli.md:32 «borrar de la cola al recibir `accepted`». Busqué «restaur|RPO|RTO|copia»: nada más.
- **Impacto:** Tras restaurar una copia de hace horas se pierden eventos que los daemons ya borraron de su cola, exportaciones a Redmine (`time_entry_exports`) y cierres; nadie sabe que hay que pedir una relectura ni hasta dónde llega la retención de cada harness.
- **Propuesta:** Documentar en 10: frecuencia y RPO, prueba de restauración trimestral, la clave de cifrado en la copia (F22) y un runbook de restauración: pedir relectura a todos los dispositivos desde la fecha de la copia (`/admin/resync-requests`; VS Code no recuperable) y dejar que la reconciliación `[Forge]` adopte las entradas de Redmine creadas después.
- **Verificación:** La única mención es 10:63, «verificar que incluyen la BD forge». No hay RPO, RTO ni restauración, y el CLI borra de su cola al recibir accepted (08:32), así que lo posterior a la última copia solo se recupera por relectura. Es operación, no esquema: S4.

### F127 · «Por encima del 70 %» (> 70) en las reglas frente a «≥ 70 %» en la statusline y el color rojo
`docs/architecture/11-insights.md:40` · P6 · contradiccion · **corregir-doc** · Umbral de contexto 70 %

- **Evidencia:** 11-insights.md:40 «3 o más llamadas por encima del 70 %»; 07-data-model.md:162 «≥ 3 llamadas por encima del 70 %»; 11-insights.md:185 «% de contexto instantáneo ≥ 70 %»; 08-cli.md:15 «used_percentage ≥ 70 %»; DESIGN.md:105 «contexto ≥ 70 %» (red-pencil).
- **Impacto:** Una llamada al 70,0 % sale en rojo en la SPA y en la statusline pero no cuenta para la sesión con contexto alto ni para R1; los tests de frontera darán resultados distintos según el documento.
- **Propuesta:** Usar ≥ 70 % en todas partes (umbral único, I1) y cambiar «por encima del» por «desde el» en 11 § 1, 07 y 09.
- **Verificación:** Son medidas distintas (regla por llamada > 70 %, statusline instantánea ≥ 70 %), pero el límite cambia de > a ≥ entre 11:40 y 07:162 por un lado, y 11:185, 08:15 y DESIGN:105 por otro. Una llamada exactamente al 70 % sale en rojo en un sitio y no cuenta en otro.

### F129 · Nada cubre medianas a 0, horas a 0 ni un periodo anterior a 0
`docs/architecture/11-insights.md:47` · P6 · omision · **corregir-doc** · Divisiones por cero

- **Evidencia:** 11-insights.md:47 «Veces lo normal | valor / mediana»; 11:142 ratio de H1–H4; 11:157 «IA por hora = gasto en IA ÷ horas de Redmine»; 11:159 «cambio ≥ 25 % … frente al periodo anterior»; 11:42 «Tasa de caché | cacheRead / contexto»; 06-valuation.md:54 «tokensCost(…) / unit_price».
- **Impacto:** En un equipo pequeño la mediana de rondas es 0 con facilidad (PRs sin revisión humana) y la de coste puede ser 0 (usos sin precio, D103); un proyecto con gasto sin horas, un periodo anterior sin gasto o un evento con tokens a 0 dividen por cero y rompen la regla o pintan rojo infinito.
- **Propuesta:** Regla general en 11 § 1: si el denominador es 0 no hay cifra ni rojo («sin referencia» / «sin horas»); validar unit_price_usd > 0 en la API.
- **Verificación:** Nada en 11 (§ 1, § 5, § 6) ni en 06 cubre una mediana a 0, horas de Redmine a 0 en IA por hora, un periodo anterior a 0 en la variación de ±25 %, un contexto a 0 en la tasa de caché ni un unit_price a 0.

### F130 · Las reglas son por issue pero las medidas son por sesión, y una sesión puede repartirse entre varias issues
`docs/architecture/11-insights.md:48` · P3 · ambiguedad · **decidir** · Sesión ↔ issue en las reglas

- **Evidencia:** 11-insights.md:48 «Peso en el coste | Coste de las sesiones o turnos que cumplen la regla sobre el coste de la issue»; 11-insights.md:96 R1 «Alguna sesión de la issue con contexto alto»; 07:162 `mv_session_stats` «por sesión»; decisions.md:98 D43 «La atribución se hace por llamada al modelo … (no por sesión completa)».
- **Impacto:** Si una sesión toca dos issues, el peso puede superar el 100 % o la misma sesión anotar dos issues; el trazo y la tabla de la ficha no saben qué parte de la sesión mostrar.
- **Propuesta:** Definir «sesión de la issue» = llamadas de la sesión imputadas a esa issue (sesión × issue) y calcular contexto alto y peso sobre esa intersección.
- **Verificación:** La atribución es por llamada (D43), así que una sesión puede repartirse entre varias issues. «Sesión de la issue» (11:96) y el peso de la sesión en el coste de la issue (11:48) no dicen si cuenta la sesión entera o solo sus llamadas de esa issue.

### F133 · Los «días» de una issue, de una sesión y de la mediana no tienen definición ni redondeo
`docs/architecture/11-insights.md:76` · P6 · ambiguedad · **decidir** · Duración en días

- **Evidencia:** 11-insights.md:76 «Duración | días de la rama creada al merge»; 11:96 «{ de D días | de H h}»; 11:125 «{coste} en {días} días»; 05-attribution.md:134 «9,80 € y 4 días»; 07-data-model.md:47 `head_branch_created_at NULL`.
- **Impacto:** Puede ser la diferencia de fechas de Madrid o el tiempo transcurrido ÷ 24 h, con o sin decimales; con varias PRs no se sabe cuál cuenta; sin `create` no se sabe qué fecha usar; para una issue en curso no se dice desde cuándo. La banda de lo normal y las medianas cambian.
- **Propuesta:** Días = (merge − creación de la rama) en horas ÷ 24, con un decimal en medianas y entero redondeado en textos; varias PRs: primera rama creada → último merge; sin `create`, la creación de la PR; en curso, hasta hoy.
- **Verificación:** 11:45 solo define «Día = fecha en Europe/Madrid»; no dice si la duración cuenta días naturales o laborables ni cómo se redondea, y tampoco qué pasa si head_branch_created_at (07:47) es NULL. Ni la sesión «de D días | de H h» (11:96) ni el «{días} días» de la ficha (11:125) tienen definición.

### F134 · La medida por issue usa las horas de la tarea, que agrupa muchas issues; las horas Forge por issue no tienen cálculo
`docs/architecture/11-insights.md:78` · P6 · inviable · **decidir** · Horas en Redmine por issue

- **Evidencia:** 11-insights.md:78 «Horas en Redmine | horas imputadas a la tarea frente a las estimadas»; 07-data-model.md:163 mv_work_units «horas (Forge y Redmine, estimadas)» por work item; 07:146 timesheet_lines por (persona, día, charge_code) sin issue; 09-api-spa.md:55 ficha «horas en Redmine frente a las estimadas».
- **Impacto:** Todas las issues de «UI/UX» mostrarían las mismas horas (las de la tarea) frente a su estimación, y el rojo > 2× saldría en todas a la vez; no hay forma definida de obtener horas por issue (Redmine imputa por tarea-día y Forge guarda líneas por tarea).
- **Propuesta:** O mostrar la medida solo cuando la tarea tiene una sola issue, o repartir los minutos de cada línea entre sus issues en proporción a los usos (como las ventanas) y guardarlo en timesheet_lines.source_windows; decidir y anotar en 11 § 3.
- **Verificación:** 11:78 mide literalmente «horas imputadas a la tarea». timesheet_lines (07:146) y project_time_entries (07:151) van por charge_code, sin work item, y D46 dice que una tarea agrupa N issues. La mediana por issue y el valor de cada issue no se pueden calcular. mv_work_units (07:163) pide horas Forge y Redmine por work item y no define cómo se reparten.

### F135 · Una sesión que cruza issues o semanas: qué llamadas cuentan y sobre qué coste se calcula el peso
`docs/architecture/11-insights.md:96` · P6 · ambiguedad · **corregir-doc** · R1 / sesión frente a issue y semana

- **Evidencia:** 11-insights.md:90 «Se evalúan sobre los usos de la persona en la semana»; 11:96 R1 «Alguna sesión de la issue con contexto alto»; 11:48 «Coste de las sesiones o turnos que cumplen la regla sobre el coste de la issue»; decisions.md:128 (D43) imputación por llamada, una sesión puede tocar varias issues.
- **Impacto:** Si el coste de la sesión incluye llamadas de otra issue, el peso puede pasar del 100 %; 2 llamadas altas el domingo y 2 el lunes no cumplen en ninguna semana; el «coste de la issue» de R1 puede ser el total o el de la semana (R3 dice «esta semana», R1 no).
- **Propuesta:** Sesión de la issue = sus llamadas imputadas a esa issue; la sesión con contexto alto se evalúa sobre la sesión entera, pero el peso usa solo el coste de sus llamadas a la issue en la semana ÷ coste de la issue en la semana.
- **Verificación:** No se define qué es «sesión de la issue» cuando sus llamadas se imputan a varias issues (D43) o caen en varias semanas, ni si el peso (11:48) usa el coste de la sesión entera o solo el imputado a la issue. 09:83 repite R1 sin aclararlo.

### F136 · No se define cuándo un turno es de esfuerzo alto ni si un turno puede cruzar sesiones o semanas
`docs/architecture/11-insights.md:98` · P6 · ambiguedad · **corregir-doc** · R3 turnos cortos

- **Evidencia:** 11-insights.md:98 «turnos de ≤ 3 llamadas con effort high o max»; 11:37 «Turno | Desde una llamada initiator = user hasta la siguiente del mismo tipo».
- **Impacto:** Un turno con effort mezclado (subagente medium, principal high) o con nulos se puede clasificar de varias formas; en sesiones paralelas «la siguiente del mismo tipo» puede ser de otra sesión; un turno a caballo del domingo y el lunes no tiene semana.
- **Propuesta:** Turno dentro de la misma sesión; esfuerzo del turno = el de su llamada `user`; el turno pertenece a la semana de su primera llamada; cuentan sus llamadas de subagente.
- **Verificación:** 11:37 define el turno sin limitarlo a la misma sesión. R3 (11:98, 09:85) no dice si un turno con esfuerzo mixto cuenta (todas las llamadas o la mayoría en high/max) ni cómo se trata un turno que cruza semanas.

### F137 · «La media» del área no dice si es media de proyectos o cociente de totales
`docs/architecture/11-insights.md:157` · P6 · ambiguedad · **corregir-doc** · IA por hora · media del área

- **Evidencia:** 11-insights.md:157 «Rojo si supera en más de un 30 % la media del área»; 11:127 «usa un {%} % más de IA por hora que la media» y «Total del área: {coste} en {horas} horas, {€/h} € por hora»; 09-api-spa.md:58 «el total del área y la media».
- **Impacto:** Media de cocientes por proyecto y cociente de totales dan cifras distintas (los proyectos pequeños pesan igual); el rojo y el titular de Proyectos cambian según el implementador, y no se dice si entran proyectos sin horas.
- **Propuesta:** Media del área = Σ gasto ÷ Σ horas de los proyectos con horas disponibles en el periodo (la misma cifra de la entradilla).
- **Verificación:** 11:157 y 11:161 hablan de «la media del área» sin fórmula. La entradilla de 11:127 («Total del área … €/h») sugiere que es el cociente de totales, pero no lo dice, y 09:58 menciona «el total del área y la media» como dos cosas distintas.

### F140 · Los motivos de un uso sin valorar no están enumerados, y falta el caso del FX de hoy
`docs/architecture/11-insights.md:177` · P2 · ambiguedad · **decidir** · Valoración pendiente con motivo

- **Evidencia:** 11-insights.md:177 «con pendientes sin motivo conocido > 1 h»; phase-2.md:102 «un uso de un modelo sin decidir sale pendiente con ese motivo sin sumar»; 04-acl.md:373 «Fines de semana/festivos: último valor publicado», sin decir qué pasa con un uso de hoy antes de que el BCE publique.
- **Impacto:** El contador de Salud y el bloqueo del cierre dependen de una lista de motivos que cada implementador inventará; un uso de hoy queda pendiente o se valora con FX de ayer y luego cambia (rompe «coste estable»).
- **Propuesta:** Lista cerrada de motivos (alias pending, sin precio en la fecha, sin FX, sin suscripción) y regla: sin FX del día se usa el último publicado y no se revalora.
- **Verificación:** No hay lista de motivos de pendiente en ningún sitio: phase-2:100 y 10:45 dicen «por motivo» y 11:177 «sin motivo conocido» sin enumerarlos. 04:373 solo trata fines de semana y festivos en el FX; no cubre un uso de hoy antes de que publique el BCE.

### F142 · El umbral «3 por issue y semana» se aplica a H4, que compara issues entregadas sin semana; el peso de R2 no está definido
`docs/architecture/11-insights.md:199` · P6 · contradiccion · **corregir-doc** · R2 / H4 compactaciones

- **Evidencia:** 11-insights.md:199 «Muchas compactaciones | 3 por issue y semana | R2, H4»; 11:145 H4 «≥ 3 compactaciones / menos» sobre issues entregadas del periodo; 11:90 «la issue muestra una: la de mayor peso en el coste».
- **Impacto:** H4 puede implementarse como «alguna semana con ≥ 3» o «≥ 3 en total»; y para R2 no se sabe qué sesiones «cumplen la regla» para calcular su peso al elegir la nota.
- **Propuesta:** H4: ≥ 3 compactaciones en total en la issue; R2: peso = coste de las sesiones de la semana con alguna compactación ÷ coste de la issue en la semana.
- **Verificación:** 11:199 aplica «3 por issue y semana» a H4, pero H4 (11:145) compara issues entregadas del periodo, sin semana. Además, el «peso en el coste» de 11:48 (sesiones o turnos que cumplen la regla) no dice qué sesiones cuentan en R2, y es lo que se usa para elegir la nota (11:90).

### F154 · El respaldo «LiteLLM JSON» y el curado manual de precios no tienen arquitectura ni paquete
`docs/grilling/decisions.md:37` · P3 · sin-trazar · **decidir** · D15/D9 fuentes de precio

- **Evidencia:** decisions.md:37 D15 «**models.dev** principal (MIT), LiteLLM JSON como fallback»; decisions.md:31 D9 «se cura a mano solo lo que no exista»; 04-acl.md:372-374 solo models.dev y BCE; 04-acl.md:374 «se corrige a mano en el alias/precio» sin endpoint; 09:16-17 no hay escritura de `price_versions`. Buscado: «LiteLLM JSON», model_prices, price_versions en 06/07/09/fases.
- **Impacto:** Un modelo sin precio en models.dev queda `unpriced` o sin valorar sin la red prevista; corregir un precio «a mano» exige SQL directo.
- **Propuesta:** Retirar de D15 el respaldo LiteLLM JSON (D103 ya cubre «sin precio») y dejar el curado manual como migración/seed fechado, anotándolo en 06.
- **Verificación:** D15 menciona «LiteLLM JSON como fallback», pero 04:370-374, 06:26 y phase-2 solo tratan models.dev y BCE, y no hay endpoint ni paquete para corregir precios a mano. El curado manual que D15 sí permite (precio por crédito) está cubierto, pero el fallback de LiteLLM no.

### F156 · Comentario de coste en repos públicos o con colaboradores externos
`docs/grilling/decisions.md:38` · P7 · omision · **decidir** · Comentario de coste en PR

- **Evidencia:** decisions.md:38 D38 «Repos **internos** → se muestran € sin restricción»; 04-acl.md:349 la App publica en las PRs de la organización; no hay regla para repos públicos o con colaboradores de cliente (búsqueda «público|externo|visibility» en 04/05: nada).
- **Impacto:** Si la organización tiene un repo público o con colaboradores de un cliente, el coste de IA en € y la tarea Redmine quedan visibles fuera de Hiberus.
- **Propuesta:** No comentar en repos con `visibility != private/internal` (o con colaboradores externos) salvo que un manager lo active; documentarlo en 05 §Coste por PR.
- **Verificación:** D38 (decisions:88) y 05:137 solo regulan los repos internos. No hay regla para repos públicos o con colaboradores externos, y la App comenta en todas las PRs de la organización.

### F159 · No se define si la cuenta atrás es en días naturales o laborables, ni qué pasa del día 1 al objetivo
`docs/grilling/decisions.md:109` · P6 · ambiguedad · **decidir** · Fecha objetivo de cierre / cuenta atrás

- **Evidencia:** decisions.md:109 (D100) «Desde el día 25… cuentan los días hasta ella; si pasa y el mes sigue abierto, dicen «cierre pendiente»»; 08-cli.md:15 `◇ 2 días sin confirmar, cierre en 3 días`; 05-attribution.md:141 «desde el día 25, los días que faltan»; 09-api-spa.md:11 GET /me/context.
- **Impacto:** El día 1 o 2 del mes siguiente ya no es «≥ 25» y el recordatorio desaparece justo antes del objetivo; «cierre en 3 días» puede salir distinto en la statusline y en la SPA; no se sabe hasta cuándo se dice «cierre pendiente» ni qué mes se cuenta si hay dos abiertos.
- **Propuesta:** Ventana = desde el día 25 del mes M hasta que M se cierra; días = naturales hasta la fecha objetivo (Madrid); después, «cierre pendiente» hasta el cierre; el mes es el abierto más antiguo. Fijarlo en el campo de GET /me/context.
- **Verificación:** D100, 08:15 y 05:141 no dicen si «cierre en 3 días» cuenta días naturales o laborables. La fecha objetivo sí está definida en laborables (06:72).

### F161 · Sin base jurídica, retención, supresión ni derecho de acceso para datos personales de empleados
`docs/grilling/decisions.md:158` · P7 · omision · **decidir** · Privacidad / RGPD

- **Evidencia:** decisions.md:158 D59 «Sin trámite legal adicional: cada persona instala Forge conscientemente»; decisions.md:189 D92 el manager ve «las comparaciones entre personas»; 07-data-model.md:171 «`usage_events`: indefinida»; 07:173 «`audit_log`: indefinida». Busqué «RGPD|GDPR|LOPD|protección de datos|base legal|consentim|supresión|derecho de acceso»: sin resultados.
- **Impacto:** Forge trata datos de actividad laboral por persona (horarios de uso, comparaciones de rendimiento) sin base jurídica documentada (el consentimiento en relación laboral es débil), sin plazo de retención ni forma de borrar o exportar los datos de una persona; añadir anonimización después obliga a tocar `usage_events`, `period_snapshots.person_id` y `audit_log`.
- **Propuesta:** Pedir criterio al DPO de Hiberus antes del despliegue (D27) y registrar una decisión: base jurídica (interés legítimo/ejecución del contrato), información a la plantilla, retención del detalle por persona (p. ej. N meses, después anonimizar `person_id` en eventos y snapshots), exportación de los datos propios desde Ajustes › Privacidad y procedimiento de supresión.
- **Verificación:** No hay nada sobre RGPD, retención, supresión ni derecho de acceso. D59 decide expresamente que no hace falta trámite legal, pero eso no cubre la retención indefinida (07:171-173) de datos ligados a personas ni qué pasa con los datos de alguien que deja la empresa. Bajo a S4 porque no es un fallo de esquema.

### F165 · No está definido cómo conoce el CLI la URL del servidor ni el issuer y el client id de Keycloak
`docs/phases/phase-1.md:48` · P4 · omision · **decidir** · Configuración del CLI (URL servidor/Keycloak)

- **Evidencia:** phase-1.md:48 «device flow Keycloak»; 08-cli.md:48 config.toml solo «p. ej. statusline previa encadenada»; 10-cross-cutting.md:60 KEYCLOAK_ISSUER solo como variable del servidor. Buscado «issuer», «server url», «FORGE_SERVER», «base url» en docs: sin definición para el CLI
- **Impacto:** El agente decide entre compilarlas en el binario, ponerlas en config.toml o descubrirlas desde el servidor. Afecta a los tests contra el servidor local y a dispositivos ya instalados.
- **Propuesta:** Valor por defecto compilado (https://forge.devhi.com.es) con override en config.toml/variable de entorno; issuer y client id publicados por el servidor en un endpoint público de configuración.
- **Verificación:** Ningún documento dice de dónde saca el CLI la URL del servidor, el issuer ni el client id forge-cli: no están en config.toml (08:48) ni en el instalador. KEYCLOAK_ISSUER (10:60) es una variable del servidor.

### F181 · Para respetar los periodos cerrados, attribution necesita valuation, pero valuation ya depende de attribution
`docs/phases/phase-2.md:46` · P4 · contradiccion · **decidir** · attribution ↔ valuation

- **Evidencia:** phase-2.md:46 «respeto de periodos cerrados y días confirmados»; 05-attribution.md:95 «consumos de periodos abiertos afectados»; 03-domain.md:49-50 «attribution → usage, catalog» / «valuation → usage, pricing, attribution»; 03:42 «sin ciclos»; isClosed lo publica valuation (03:62)
- **Impacto:** dependency-cruiser (P1.2) rechaza el import, o aparece un ciclo entre módulos.
- **Propuesta:** Sacar Period/isClosed a un módulo o kernel sin dependencias (p. ej. `periods` leído por attribution y valuation), o pasar el estado del periodo como parámetro desde el job.
- **Verificación:** El recálculo «solo de periodos abiertos» (05:95, phase-2:46) necesita isClosed, que publica valuation (03:62). Pero valuation ya depende de attribution (03:49-50) y 03:42 prohíbe los ciclos.

## S5 · UI

### F028 · El aviso de campo «Redmine» inválido en «Horas» no está en la respuesta de timesheets ni en el entregable de la SPA
`docs/architecture/04-acl.md:367` · P3 · sin-trazar · **corregir-doc** · D67 aviso en «Horas»

- **Evidencia:** 04-acl.md:367 «aviso en «Horas» de quien trabajó en la issue y en `/admin/health`»; phase-2.md:57 P2.3c lo promete; 05:51 ««Horas» lo dice ("la issue #56 no tiene tarea Redmine")»; 09:13 `GET /me/timesheets/{date}` «líneas por tarea con desglose por issue + grupos "sin tarea"» sin avisos; phase-2.md:78-81 P2.4b sin aviso.
- **Impacto:** El aviso queda sin implementar o se inventa su forma; la persona no sabe por qué un uso con issue sale «Sin tarea».
- **Propuesta:** Añadir a los grupos «Sin tarea» de `GET /me/timesheets/{date}` el `workItemId` y su `chargeCodeError`, y una línea de aceptación en P2.4b.
- **Verificación:** Lo prometen 04:367, phase-2:57 y 05:51, pero ni la respuesta de GET /me/timesheets/{date} (09:13) ni los entregables y la aceptación de P2.4b (phase-2:78-81) incluyen el aviso del campo «Redmine» inválido.

### F031 · «Por tu revisión de la PR #312» y «Por la rama docs/4833-…» → tarea #4833 no salen del algoritmo
`docs/architecture/05-attribution.md:75` · P3 · sin-trazar · **corregir-doc** · Horas · «de dónde viene»

- **Evidencia:** 05:75 «de dónde viene (la issue, la rama o la revisión de una PR…)»; Main.dc.html:393 «'Por tu revisión de la PR #312'» y «'#4833 Documentar la API de pedidos', 'Por la rama docs/4833-api-pedidos'»; 05:55 `source: manual|active_context|work_item`, `workItemSource: manual|active_context|branch`; decisions.md:170 D83 «Forge no necesita identificar al autor de la PR ni el login de GitHub»; 05:43 el número de la rama es una issue GitHub, no una tarea Redmine.
- **Impacto:** No existe origen «revisión de PR» ni vínculo rama → tarea Redmine; el prototipo induce a implementar una ruta de imputación no decidida.
- **Propuesta:** Limitar «de dónde viene» a issue, rama (vía issue), contexto activo o asignado a mano, y corregir los ejemplos del prototipo.
- **Verificación:** Main.dc.html:393-395 muestra «Por tu revisión de la PR #312» y «Por la rama docs/4833-api-pedidos» en la tarea #4833, y 05:75 menciona «la revisión de una PR». Pero el algoritmo (05:37-51, 05:55) no tiene ninguna fuente de revisión de PR, y el número de la rama es una issue GitHub, no una tarea Redmine (05:43).

### F042 · La línea de referencia del comentario tiene dos plantillas y no dice qué tipo ni qué tarea usar si la PR cierra varias issues
`docs/architecture/05-attribution.md:134` · P3 · contradiccion · **corregir-doc** · Comentario de la PR · lo normal

- **Evidencia:** 05:134 «Una Feature normal: 9,80 € y 4 días. [Ver en Forge]»; 11-insights.md:187 «con referencia, «{X,X} veces lo normal de una {tipo}»»; 05:133 una sola línea «Redmine #4821 …»; 05:106 la PR agrega «sus issues de cierre» (varias) y D98 permite usos de la issue en otra tarea.
- **Impacto:** P3.4 tendrá que elegir plantilla; con varias issues de cierre o tareas distintas el comentario no está definido.
- **Propuesta:** Unificar en 11 § 8 la plantilla (mediana de coste y días, como D37) y fijar: una línea Redmine por tarea con coste en la PR y la referencia solo si todas las issues de cierre son del mismo tipo.
- **Verificación:** Dos plantillas distintas: 05:134 «Una Feature normal: 9,80 € y 4 días» y 11-insights:187 «{X,X} veces lo normal de una {tipo}». Tampoco se dice qué tipo ni qué tarea se muestran si la PR cierra varias issues (05:106, D98).

### F077 · audit_log no tiene ningún lector
`docs/architecture/07-data-model.md:133` · P1 · omision · **corregir-doc** · audit_log

- **Evidencia:** 07:133 `audit_log(id, at, actor_person_id, action, entity_type, entity_id, payload)`; 09:59 Cierre muestra «reapertura con motivo»; 10:15 lista lo que se audita. Buscado: audit_log en 09, fases, visual-direction: nada.
- **Impacto:** El motivo de la reapertura que muestra Cierre de mes no tiene columna en `periods` y nadie define la consulta a `audit_log`; los cambios de precio y de catálogo auditados no se ven en ninguna pantalla.
- **Propuesta:** Guardar `reopened_reason`/`reopened_at` en `periods` (o que `GET /periods` lea `audit_log`) y declarar que el resto de `audit_log` es solo para consulta técnica.
- **Verificación:** Lo refuerza visual-direction.md:211: «Meses cerrados… si se reabrió, el motivo». periods no tiene columna de motivo (07:128), así que el motivo solo puede salir de audit_log, y ningún endpoint ni paquete dice que se lea de ahí.

### F108 · Catálogo figura con lectura para no managers, pero el menú lo oculta; el contador de Catálogo en `GET /me` no se limita a managers
`docs/architecture/09-api-spa.md:61` · P3 · contradiccion · **corregir-doc** · Catálogo · perfil y contador

- **Evidencia:** 09:61 «`/catalog` | Catálogo | manager (escritura)»; 09:46 «Sin rol de manager, Gestión solo muestra Proyectos»; visual-direction.md:223 «Catálogo (`/catalog`, manager; Gestión)»; 09:12 `GET /me` «cosas por decidir en Catálogo y lo que falla en Salud si es manager» (la condición solo acompaña a Salud).
- **Impacto:** La SPA puede dejar `/catalog` accesible por URL a no managers y mostrarles un contador de algo que no pueden ver.
- **Propuesta:** Marcar Catálogo como «manager» en 09 y limitar a managers el contador de Catálogo en `GET /me`.
- **Verificación:** «manager (escritura)» (09:61) da a entender que todos pueden leer, pero el menú oculta Catálogo a quien no es manager (09:46). La frase de GET /me (09:12) no deja claro si el contador de Catálogo es solo para managers.

### F131 · No se define si los umbrales se comparan con el valor exacto o con la cifra redondeada que se muestra
`docs/architecture/11-insights.md:48` · P6 · ambiguedad · **corregir-doc** · Umbral frente a cifra redondeada

- **Evidencia:** 11-insights.md:47 «valor / mediana, con un decimal»; 11:48 «en % entero. Se dice solo si es ≥ 30 %»; 11:100 R5 «Coste > 2× lo normal»; 11:203 «> 2× la mediana».
- **Impacto:** Con un ratio de 2,04 sale «2,0 veces lo normal» en rojo; un peso del 29,6 % se mostraría «30 %» pero no se menciona; el lector ve incoherencias en la frontera y los tests de frontera son ambiguos.
- **Propuesta:** Comparar siempre sobre el valor exacto y mostrar redondeado hacia el lado del umbral (truncar, p. ej. 2,04 → «2,0» se muestra como «2,1» o comparar sobre el valor redondeado); elegir una regla y escribirla en § 1.
- **Verificación:** No se dice si 2× o ≥ 30 % se comparan con el valor exacto o con el redondeado («2,0 veces» puede mostrarse con un ratio de 1,96). Es menor, pero no está definido.

### F138 · El umbral de 48 h sin heartbeat salta cada fin de semana y en WSL apagado
`docs/architecture/11-insights.md:169` · P2 · inviable · **decidir** · Dispositivo «Sin conexión»

- **Evidencia:** 11-insights.md:169 «Sin conexión | Sin heartbeat > 48 h | rojo»; 08-cli.md:63 WSL «se detiene tras 30 min sin cambios ... Lo que pase con WSL apagado no existe (no hay uso)»; 08-cli.md:62 Linux «el daemon corre mientras haya sesión».
- **Impacto:** Cada lunes casi todos los portátiles (viernes 18 h → lunes 9 h = 63 h) y las distros WSL sin usar salen en rojo y suman a los contadores de Ajustes y Salud; el aviso deja de significar algo.
- **Propuesta:** Contar el umbral en horas laborables del calendario (D108) o en días laborables, y que un dispositivo WSL sin heartbeat cuente como «Sin uso» salvo que otro dispositivo de la persona mande usos de ese harness.
- **Verificación:** 11:169 marca rojo con más de 48 h sin heartbeat y no excluye fines de semana ni festivos (el WorkCalendar existe pero no se usa aquí). Un portátil apagado de viernes a lunes, o WSL detenido (08:63), sale «Sin conexión» en rojo. El test de phase-2:102 (49 h) lo confirma.

### F141 · La previsión lineal no tiene fórmula
`docs/architecture/11-insights.md:189` · P6 · omision · **decidir** · Previsión lineal del mes

- **Evidencia:** 11-insights.md:189 «Previsión lineal (D82): «A este ritmo, {mes} acabará en {importe}.»»; decisions.md:167 (D82) «la previsión lineal a fin de mes»; visual-direction.md:133 «A este ritmo, diciembre acabará en 284,21 €.». Busqué 'previsi', 'forecast', 'a este ritmo': ninguna fórmula.
- **Impacto:** No se sabe si se divide por días naturales o laborables (el calendario existe), si cuenta hoy (parcial) ni qué se muestra el día 1 (extrapolar unas horas a 30 días da cifras absurdas); el test no es verificable.
- **Propuesta:** Previsión = gasto hasta ayer ÷ días laborables transcurridos hasta ayer × días laborables del mes + gasto de hoy; sin días laborables transcurridos, no se muestra.
- **Verificación:** «Lineal» aparece en D82, 11:189, phase-2:25 y visual-direction:133, pero ninguno dice si se proyecta por días naturales o laborables (con el WorkCalendar disponible), ni qué hace con el día de hoy, que aún está incompleto. Es un cálculo de pantalla, así que bajo la severidad a S5.

### F143 · Efecto de «Sin precio» distinto en prototipo y en 06
`docs/design/prototype/Catalog.dc.html:411` · P2 · contradiccion · **corregir-doc** · model_aliases unpriced

- **Evidencia:** Catalog.dc.html:411 «a.pick === 'none' ? 'Sus usos quedan sin coste.'»; 06-valuation.md:59 «en una suscripción credits el coste sale de los créditos reportados y solo falta la tarifa API»; 06-valuation.md:54 Copilot sin créditos reportados se calcula por tokens: con alias unpriced no hay modelo y no se define el coste.
- **Impacto:** El manager decide creyendo que el uso queda a 0 € cuando en Copilot no; y el caso Copilot sin créditos reportados y alias unpriced no tiene valoración definida.
- **Propuesta:** El texto del prototipo depende de la unidad («Se valora por créditos; sin tarifa API» / «Sus usos quedan a 0 €»); en 06, Copilot sin créditos reportados con alias unpriced = 0 € y cuenta como uso sin precio.
- **Verificación:** La cita es literal, pero está en Catalog.dc.html:511, no en la 411. Los dos alias del prototipo (443-444) son de Copilot, una suscripción en créditos, y para esos 06:59 dice que el coste sale de los créditos y que solo falta la tarifa API. «Sus usos quedan sin coste» contradice 06.

### F145 · Cerrar con días sin confirmar: casilla de aceptación sí o no
`docs/design/visual-direction.md:209` · P2 · contradiccion · **corregir-doc** · periods: open→closed

- **Evidencia:** phase-3.md:36 «con días sin confirmar se puede cerrar solo marcando que se entiende»; 06-valuation.md:72 «el manager confirma que cierra con ellos como están»; visual-direction.md:209 «no hay casilla de «acepto»: si quedan días sin confirmar, «Cerrar diciembre» primero enseña cómo quedará el mes»; 09-api-spa.md:18 «POST /periods/{p}/close» sin cuerpo.
- **Impacto:** La guarda de la transición y el contrato del endpoint (¿parámetro de confirmación? ¿409 sin él?) no se pueden implementar ni testear de forma única.
- **Propuesta:** Alinear phase-3 y 06 con visual-direction: la confirmación es el segundo paso de vista previa; si se quiere guarda en servidor, POST close con {acknowledgeUnconfirmedDays: true} y 409 sin él.
- **Verificación:** phase-3:36 pide «marcando que se entiende», mientras que visual-direction:209 dice «no hay casilla de acepto» y propone una vista previa con «Cerrar así». Es una contradicción de flujo de UI. POST /periods/{p}/close no necesita ningún parámetro para la vista previa, así que la severidad queda en S5 y no en S3.

### F148 · El titular «Forge no puede enviar tus horas a Redmine.» no sale de ninguna regla de 11-insights
`docs/design/visual-direction.md:252` · P3 · sin-trazar · **corregir-doc** · Ajustes · h1 de envío a Redmine

- **Evidencia:** visual-direction.md:252 «(«Tu portátil Windows no se conecta desde el martes 15.», «Forge no puede enviar tus horas a Redmine.»)»; 11-insights.md:5 «Nada de lo que muestre la SPA puede quedar fuera de este documento»; 11-insights.md:131 «Ajustes | Lo que no funciona (§ 7)» y § 7 (11:167-175) solo estados de dispositivo; el contador de Ajustes (09:12) solo «falta de clave Redmine».
- **Impacto:** El fallo de exportación (`time_entry_exports.status = failed`) no tiene regla, prioridad ni contador.
- **Propuesta:** Añadir a 11 § 7 el estado «Envío a Redmine fallido» (persona, rojo) y sumarlo al contador de Ajustes.
- **Verificación:** En 11-insights no aparece ninguna regla ni plantilla de fallo de envío a Redmine: § 5 Ajustes remite a § 7, que solo tiene estados de dispositivo. Esto incumple 11:5 y D106.

### F160 · La validación mensual de créditos por persona frente a su cuenta no tiene pantalla ni paquete
`docs/grilling/decisions.md:120` · P3 · sin-trazar · **decidir** · D81 validación mensual de unidades

- **Evidencia:** decisions.md:120 D81 «Validación mensual de **unidades** (créditos) frente a lo que cada persona ve en su cuenta»; decisions.md:119 D73 «explica una diferencia en la validación de unidades»; Tu gasto del mes (09:52, D82) muestra «coste en € de cada suscripción», no créditos; Cierre (visual-direction.md:210) muestra unidades del equipo, no por persona. Buscado: validación, créditos, unidades en 09, visual-direction y fases.
- **Impacto:** Nadie puede comparar sus créditos con github.com; la verificación de la conversión nano AIU (04-acl.md:166) no tiene dónde hacerse tras F1.
- **Propuesta:** Mostrar las unidades (créditos) junto al € de cada suscripción en «Tu gasto del mes», o retirar la validación de D81.
- **Verificación:** La validación mensual de créditos por persona solo aparece en D81 y D73. No hay pantalla, endpoint ni paquete que la soporte.

## S6 · redacción / plan

### F001 · La validación < 5 % compara meses de Madrid con meses del vendor, probablemente en UTC
`docs/architecture/01-vision.md:77` · P6 · no-verificable · **aceptar-riesgo** · Validación mensual de unidades

- **Evidencia:** 01-vision.md:77 «Diferencia < 5 % entre los créditos/unidades que calcula Forge y los que cada persona ve en su cuenta del vendor»; 07-data-model.md:72 `period char(7) -- 'YYYY-MM' Europe/Madrid`.
- **Impacto:** Los usos entre las 22:00/23:00 UTC del último día y la medianoche UTC caen en meses distintos en Forge y en GitHub; en meses con poco uso la diferencia puede pasar del 5 % sin que haya error.
- **Propuesta:** Hacer la validación con un filtro por UTC (una consulta ad hoc sobre occurred_at) o anotar que la frontera de mes explica parte de la diferencia.
- **Verificación:** 01-vision.md:77 y 07-data-model.md:72 citados literalmente; ningún doc dice en qué zona se cuenta el mes para la validación manual frente al vendor. El efecto es pequeño (solo las horas del borde de mes) y queda dentro del margen del 5 %. Es un matiz de redacción.

### F008 · El ejemplo canónico del contrato (y el de Ajustes › Privacidad) envía costUsd en Claude Code; la ACL dice que es null
`docs/architecture/03-domain.md:100` · P3 · contradiccion · **corregir-doc** · reported.costUsd de Claude Code

- **Evidencia:** 03-domain.md:92 «"tool": { "kind": "claude_code" …» y 03-domain.md:100 «"reported": { "costUsd": 0.0311, "credits": null }»; 04-acl.md:90 «`reported.costUsd = null`»; Settings.dc.html:551 «reported: { costUsd: 0.0311 …» y el mismo ejemplo no incluye `contextLimit` (D107) aunque se presenta «tal cual sale de tu dispositivo» (visual-direction.md:264).
- **Impacto:** P1.1 genera `contracts/examples/` a partir de 03: un ejemplo válido de Claude Code con coste contradice al recolector y a la regla de 06 («`reported.costUsd` si existe y > 0»); la pantalla de Privacidad mostraría un evento que no es el real.
- **Propuesta:** Poner `costUsd: null` en el ejemplo de 03 y del prototipo y añadir `contextLimit: null`; o, si Claude Code sí aporta coste, documentar su origen en 04.
- **Verificación:** Contradicción literal: 03:92/100 (claude_code con costUsd 0.0311) frente a 04-acl.md:90 (costUsd = null). Lo mismo en Settings.dc.html:551, donde además falta contextLimit. La regla normativa (04) es clara y el schema es la fuente de verdad, así que es un ejemplo mal redactado: baja a S6.

### F013 · syncRedmine aparece disparado por webhooks, pero Redmine no tiene webhooks en ninguna otra parte
`docs/architecture/03-domain.md:135` · P5 · contradiccion · **corregir-doc** · catalog.syncRedmine

- **Evidencia:** 03-domain.md:135 «`catalog.syncRedmine` / `catalog.syncGithub` | cron + webhooks»; 02-architecture.md:20-22 solo «REST (clave personal)» para Redmine; 04-acl.md:331-345 solo llamadas REST salientes; 09-api-spa.md:23 solo `POST /webhooks/github`.
- **Impacto:** Un implementador puede buscar o montar un receptor de webhooks de Redmine (que el core no ofrece) o dar por hecho que los cambios en Redmine llegan al instante.
- **Propuesta:** Separar las filas: `catalog.syncRedmine` = cron (+ «Sincronizar» manual); `catalog.syncGithub` = cron + webhooks.
- **Verificación:** 03:135 agrupa los dos syncs con «cron + webhooks», pero en 02, 04 y 09 los únicos webhooks son de GitHub (09:23, 04:349). Redmine solo se lee por REST. Es redacción.

### F043 · 06 lee `tokens.speed`; el contrato tiene `speed` en la raíz del evento
`docs/architecture/06-valuation.md:50` · P6 · contradiccion · **corregir-doc** · speed

- **Evidencia:** 06-valuation.md:50 «si `tokens.speed = fast`»; 03-domain.md:99 `"speed": "standard"` al nivel de `tokens`, no dentro; 07-data-model.md:76 columna `speed`.
- **Impacto:** Quien implemente el contrato o la valoración desde 06 puede colocar el campo en otro sitio; el fast mode no se aplicaría (coste ×0,5) o el esquema JSON rechazaría eventos.
- **Propuesta:** Cambiar 06 a `speed = fast` (campo de la raíz del evento).
- **Verificación:** 03:99 pone speed en la raíz del evento y 07:76 tiene la columna speed. 06:50 escribe «tokens.speed». Es una errata de redacción, no un contrato ambiguo: baja a S6.

### F157 · «hash opcional» de rutas frente a ruta en claro en el contrato
`docs/grilling/decisions.md:59` · P7 · contradiccion · **decidir** · context.path (contrato)

- **Evidencia:** decisions.md:59 «Rutas/carpetas se envían normalizadas (relativas al home, hash opcional)»; 03-domain.md:104 `"path": "~/dev/vw-picking/web"` en claro; 07-data-model.md:75 `ctx_path … agrupa lo pendiente en «Horas»`; 05-attribution.md:69 muestra `~/Descargas`. Busqué «hash opcional|hash de la ruta»: solo decisions:59.
- **Impacto:** Las rutas pueden contener nombres de clientes o de carpetas personales; si más tarde se decide hashearlas, los eventos ya enviados y guardados siguen en claro y el contrato cambia.
- **Propuesta:** Decidir antes de P1.1: ruta en claro (la necesita «Horas» para agrupar y mostrar) y quitar «hash opcional» de decisions:59, explicándolo en Ajustes › Privacidad; o hash con la ruta solo en local y en «Horas» una etiqueta corta.
- **Verificación:** «Hash opcional» solo aparece en decisions:59. No hay contradicción real: el contrato (03:104) y «Horas» (05:69) necesitan la ruta en claro, y el hash nunca se decidió. Es un resto de redacción que conviene quitar, no un problema de contrato, así que bajo de S1 a S6.

### F162 · P1.1 escribe openapi de /v1/ingest/events y /v1/me sin 09-api-spa en su «Lee»
`docs/phases/phase-1.md:8` · P4 · omision · **corregir-doc** · P1.1 Lee

- **Evidencia:** phase-1.md:8 «Lee: AGENTS.md, 02-architecture.md (...), 03-domain.md (contrato UsageEvent v1)»; phase-1.md:13 «contracts/openapi.yaml con /healthz, /v1/me, /v1/ingest/events». La forma está solo en 09-api-spa.md:5 «errores RFC 9457», :9 «respuesta {accepted, duplicated, superseded, rejected[]}», :12 contenido de GET /me
- **Impacto:** El agente inventa la respuesta de ingesta y el formato de error. P1.3a/P1.3b tendrían que rehacer el contrato.
- **Propuesta:** Añadir 09-api-spa.md (§ API REST: convenciones, Ingesta, Yo) al «Lee» de P1.1.
- **Verificación:** El «Lee» de P1.1 (phase-1:8) no incluye 09, y la forma de la respuesta de ingesta y de GET /me, junto con RFC 9457, solo está en 09:5-12. Es una omisión de proceso: S6.

### F163 · El despliegue en Hetzner da por hechos accesos que no figuran en Dudas abiertas
`docs/phases/phase-1.md:28` · P4 · omision · **corregir-doc** · P1.2 prerrequisitos de despliegue

- **Evidencia:** phase-1.md:28 «workflow de despliegue por SSH en tag server-v*»; :29 «https://forge.devhi.com.es/healthz responde tras desplegar»; 10-cross-cutting.md:12 «HTTPS vía proxy inverso existente»; :62 «push a registro (GHCR) → despliegue por SSH». progress.md:74 solo resuelve el dominio y :83 Keycloak/Postgres. Buscado «SSH», «GHCR», «proxy», «TLS» en progress.md: sin entradas
- **Impacto:** P1.2 no se puede cerrar: faltan la clave SSH de Actions, el pull de GHCR en el servidor y la ruta del proxy con certificado.
- **Propuesta:** Añadir a Dudas abiertas («Antes de P1.2»): clave SSH de despliegue como secreto de Actions, acceso del servidor a GHCR, y ruta y TLS de forge.devhi.com.es en el proxy existente.
- **Verificación:** progress.md no tiene ninguna entrada sobre el acceso SSH al host de Hetzner, el registro GHCR ni la configuración del proxy y TLS existentes. Solo están el dominio y Keycloak/Postgres.

### F166 · P1.4 guarda el estado en collector_state y los umbrales en config.toml sin 08 § Centro Forge en su «Lee»
`docs/phases/phase-1.md:59` · P4 · omision · **corregir-doc** · P1.4 Lee

- **Evidencia:** phase-1.md:61 «estado en collector_state (...) umbrales en config.toml»; la definición está en 08-cli.md:53 «collector_state (estado ok | untested | paused, motivo, desde, última actividad y último evento)» y :48 config.toml. Lee (phase-1.md:59): solo «08-cli.md (§ forge debug fixtures y forge debug schema)». La semántica de forge resync (08:19) tampoco está incluida
- **Impacto:** El agente define a ciegas los campos del estado que luego consumen el heartbeat (P1.6) y doctor (P1.7).
- **Propuesta:** Añadir 08-cli.md § Centro Forge y la fila de forge resync al «Lee» de P1.4.
- **Verificación:** El «Lee» de P1.4 (phase-1:59) solo incluye las secciones de debug de 08, pero el paquete usa collector_state y config.toml (08:48, 08:53) y forge resync (08:19).

### F167 · P1.4 no cabe en una sesión
`docs/phases/phase-1.md:61` · P4 · inviable · **corregir-doc** · P1.4 tamaño

- **Evidencia:** phase-1.md:61-66: ejecutor común D104 (pausa, reintentos, actividad 24 h), recolector Claude Code (3 fuentes, incluida model-calls), recolector opencode (v2 + v1, ventana 24 h, créditos), initiator/effort, forge resync, forge debug fixtures/schema y fixtures; aceptación (:67) con más de 20 comprobaciones
- **Impacto:** El paquete se corta a medias y deja la política D104 o un recolector sin tests.
- **Propuesta:** Dividirlo ya: P1.4a ejecutor D104 + recolector fake + debug schema/fixtures + resync; P1.4b Claude Code; P1.4c opencode.
- **Verificación:** Es una cuestión de juicio, pero el alcance es claramente grande: un ejecutor común, dos recolectores con varias fuentes, resync, dos comandos de debug y más de 20 comprobaciones de aceptación. Choca con la regla de AGENTS de un paquete por sesión.

### F169 · La aceptación de forge update en P1.6 depende de /downloads, /cli/versions y GoReleaser, que llegan en P1.7
`docs/phases/phase-1.md:91` · P4 · omision · **corregir-doc** · P1.6 forge update

- **Evidencia:** phase-1.md:90 «forge update (sustitución por renombrado en Windows)»; :91 «forge update con el daemon corriendo en Windows termina sin errores y el daemon queda en la versión nueva»; 08-cli.md:72 «Descargar la versión nueva, verificar SHA-256» desde /downloads; P1.7 (phase-1.md:101) crea GoReleaser, /downloads/* y /cli/versions
- **Impacto:** P1.6 no puede probar la actualización real sin construir antes la distribución de P1.7.
- **Propuesta:** En P1.6, probar forge update contra un servidor de descargas falso (httptest) y pasar la prueba con releases reales a la aceptación de P1.7.
- **Verificación:** La aceptación de P1.6 (phase-1:91) exige que forge update funcione, pero /downloads, /cli/versions y GoReleaser llegan en P1.7 (phase-1:101). Habría que hacerlo contra un servidor simulado, y eso no está dicho.

### F171 · Las comprobaciones de doctor que exige P1.7 se describen en 04-acl, que no está en su «Lee»
`docs/phases/phase-1.md:97` · P4 · omision · **corregir-doc** · P1.7 Lee (doctor)

- **Evidencia:** phase-1.md:100 «las de VS Code, D30, el aviso de workspaces ssh-remote, D76, y los modelos de LiteLLM sin precio en la configuración de opencode, D101»; dónde y cómo se detectan está en 04-acl.md:250-252 (ssh-remote, wsl) y 04-acl.md:299 (provider.litellm.models.<m>.cost). Lee de P1.7 (:97): 08, 10, 09
- **Impacto:** El agente no sabe qué fichero leer para detectar los workspaces ni los modelos sin precio.
- **Propuesta:** Añadir 04-acl.md (§ Copilot en VS Code: Remote-WSL/SSH, § opencode v2: configuración de LiteLLM) al «Lee» de P1.7.
- **Verificación:** Las comprobaciones de doctor para ssh-remote, wsl y LiteLLM sin precio están en 04:250-252 y 04:299, y 04 no está en el «Lee» de P1.7 (phase-1:97).

### F173 · P2.1 crea el tema sin docs/design/tokens.md, que tiene una sección escrita para él
`docs/phases/phase-2.md:8` · P4 · omision · **corregir-doc** · P2.1 Lee (tokens)

- **Evidencia:** phase-2.md:8 Lee: «DESIGN.md, docs/design/visual-direction.md y docs/design/prototype/README.md»; tokens.md:93 «## Para shadcn/ui (P2.1)»; tokens.md:3 «listos para pasarlos al tema de web/ en P2.1»; visual-direction.md:3 «Los valores exactos están en DESIGN.md y tokens.md»
- **Impacto:** El tema se hace sin el mapeo a shadcn ni los patrones y el movimiento que solo están en tokens.md.
- **Propuesta:** Añadir docs/design/tokens.md al «Lee» de P2.1.
- **Verificación:** tokens.md:3 y tokens.md:93 están escritos para P2.1, pero el «Lee» de P2.1 (phase-2:8) no lo incluye. Es una omisión de lectura: S6.

### F175 · P2.1 no cabe en una sesión
`docs/phases/phase-2.md:10` · P4 · inviable · **corregir-doc** · P2.1 tamaño

- **Evidencia:** phase-2.md:10-13: SPA completa (Vite, Router/Query, shadcn, tema claro/oscuro, navegación, vacíos, OIDC PKCE, Tu trabajo) + módulo pricing con 5 agregados + ACL models.dev y BCE con fixtures + job y carga inicial + 2 API + pestañas de Catálogo
- **Impacto:** La sesión se corta y deja a medias o la base de la SPA o la valoración de referencia, que bloquea P2.2.
- **Propuesta:** Dividir: P2.1a SPA base (tema, navegación, login, Tu trabajo vacío); P2.1b pricing + ACL + API + Catálogo de modelos/suscripciones.
- **Verificación:** Es una cuestión de juicio, pero P2.1 junta la SPA base completa, el módulo pricing, dos ACL con fixtures, jobs, API y pantallas de Catálogo. Es demasiado para una sesión.

### F177 · Varios paquetes tocan web/ sin DESIGN.md ni visual-direction en «Lee», contra AGENTS.md
`docs/phases/phase-2.md:20` · P4 · contradiccion · **corregir-doc** · Lee de paquetes con SPA (P2.2, P2.3a, P3.3)

- **Evidencia:** AGENTS.md (mapa) «DESIGN.md (...) Léelo antes de tocar web/»; phase-2.md:20 (P2.2, hoja «Tu gasto», :25) Lee sin DESIGN.md ni visual-direction; phase-2.md:32 (P2.3a, SPA /catalog) sin DESIGN.md; phase-3.md:31 (P3.3, /period-close y /reports, :35 cita «visual-direction.md § Cierre de mes») sin DESIGN.md, visual-direction ni 11-insights (§ 5 titulares, § 8 Cierre)
- **Impacto:** Pantallas hechas sin especificación visual ni textos de titulares; o el agente rompe la regla de leer solo el «Lee».
- **Propuesta:** Añadir DESIGN.md y su sección de visual-direction.md a P2.2, P2.3a y P3.3, y 11-insights.md § 5 y § 8 a P3.3.
- **Verificación:** P2.2 toca web/ y no tiene DESIGN.md ni visual-direction en su «Lee». P2.3a tiene visual-direction pero no DESIGN.md. P3.3 no tiene ninguno de los dos, ni 11-insights. Incumple la indicación de AGENTS de leerlos antes de tocar web/. Es de proceso: S6.

### F178 · P2.2 crea v_event_costs, que une con la imputación, pero las tablas de imputación llegan en P2.3b
`docs/phases/phase-2.md:24` · P4 · contradiccion · **corregir-doc** · v_event_costs

- **Evidencia:** phase-2.md:24 «Vista v_event_costs»; 07-data-model.md:158 «v_event_costs: evento × imputación (partida, proyecto, cliente, work item) × valoración en EUR»; attributions se crea en P2.3b (phase-2.md:46) y catalog en P2.3a
- **Impacto:** La vista no compila en P2.2 o se define sin imputación y hay que rehacerla (y todo lo que la usa) en P2.3b.
- **Propuesta:** P2.2 crea una vista de coste sin imputación (o solo la valoración) y P2.3b amplía v_event_costs con LEFT JOIN a la imputación y el catálogo.
- **Verificación:** v_event_costs (07:158) cruza con attribution y catalog, que se crean en P2.3a y P2.3b, después de P2.2 (phase-2:24). Es un problema de orden del plan, no de diseño del esquema: S6.

### F182 · P2.3c cita «05-attribution § resolución tardía», que no existe
`docs/phases/phase-2.md:53` · P4 · obsoleto · **corregir-doc** · P2.3c Lee

- **Evidencia:** phase-2.md:53 «05-attribution.md (§ cadena, algoritmo paso 3, resolución tardía)»; encabezados de 05: Destino único, Cadena de resolución, Algoritmo, Revisión diaria, Horas sugeridas, Recálculo, Atribución por llamada, Coste por PR, Contexto para statusline. Buscado «resolución tardía» en 05: sin resultado
- **Impacto:** El agente no encuentra lo que debe leer sobre resolver usos pendientes al rellenar el campo.
- **Propuesta:** Cambiarlo por «§ Recálculo» (05:93).
- **Verificación:** 05 no tiene ninguna sección «resolución tardía». Sus encabezados (05:5-139) son Destino único, Cadena, Algoritmo, Revisión diaria, Horas sugeridas, Recálculo, Atribución por llamada, Coste por PR y Contexto.

### F184 · P2.4a probablemente no cabe en una sesión
`docs/phases/phase-2.md:66` · P4 · inviable · **corregir-doc** · P2.4a tamaño

- **Evidencia:** phase-2.md:66-69: módulo timesheets (ventanas, líneas con desglose, grupos sin tarea, selector, confirmar/reabrir, usos tras confirmar, aviso de jornada con lectura de Redmine) + WorkCalendar con YAML y Zod + job de exportación con reconciliación y PUT/DELETE + 4 grupos de API; aceptación (:70) con 12 comprobaciones
- **Impacto:** Se cortaría entre el cálculo del día y la exportación a Redmine, que es la parte delicada (duplicados).
- **Propuesta:** Dividir: P2.4a1 WorkCalendar + día, líneas, asignar, confirmar y API; P2.4a2 timesheets.export con reconciliación.
- **Verificación:** Es una cuestión de juicio, pero el alcance es amplio: módulo timesheets, WorkCalendar con YAML y Zod, exportación con reconciliación, 4 grupos de API y 12 comprobaciones.

### F188 · P2.5 usa endpoints que solo están en 09-api-spa, que no está en su «Lee»
`docs/phases/phase-2.md:108` · P4 · omision · **corregir-doc** · P2.5 Lee

- **Evidencia:** phase-2.md:111 «forge timesheet [date] (...) forge use (tarea Redmine o issue)»; necesitan GET /me/timesheets?from&to, GET /me/assign-targets?q, POST/DELETE /me/active-context (09-api-spa.md:13-14), con su forma solo en 09; Lee (:108): 08 y 05
- **Impacto:** El agente adivina los parámetros o lee fuera de su «Lee».
- **Propuesta:** Añadir 09-api-spa.md (§ API: Horas, Contexto, Contexto activo) al «Lee» de P2.5.
- **Verificación:** El «Lee» de P2.5 (phase-2:107) no incluye 09, y GET /me/timesheets, GET /me/assign-targets y /me/active-context solo están definidos en 09:13-14.

### F190 · Equipo usa «lo normal de cada tipo» y la vista «Por herramienta» sin 11-insights § 2 y § 3 en el «Lee»
`docs/phases/phase-3.md:19` · P4 · omision · **corregir-doc** · P3.2 Lee (11-insights)

- **Evidencia:** phase-3.md:19 Lee «11-insights.md (§ 1, § 5.1–5.4, § 6, § 9)»; :23 «lo normal de cada tipo y las cinco vistas»; lo normal está en 11-insights.md § 3 (:69) y qué reglas aplican a cada harness en § 2 (:50)
- **Impacto:** Medianas y cobertura por herramienta calculadas de otra forma que en P3.4.
- **Propuesta:** Añadir 11-insights.md § 2 y § 3 al «Lee» de P3.2.
- **Verificación:** El «Lee» de P3.2 (phase-3:19) no incluye 11 § 2 (cobertura por herramienta) ni § 3 (las medidas de lo normal por tipo). La definición de lo normal en § 1 sí está incluida.

### F191 · Los recordatorios de cierre en statusline y `forge status` están en P2.5 y otra vez en P3.3
`docs/phases/phase-3.md:34` · P3 · redundante · **corregir-doc** · D50 recordatorios desde el día 25

- **Evidencia:** phase-2.md:110 «`GET /v1/me/context` (… los días hasta la fecha objetivo de cierre, D100)» y phase-2.md:113 aceptación «desde el día 25, `◇ 2 días sin confirmar, cierre en 3 días`»; phase-3.md:34 «Recordatorios desde el día 25 en la statusline y en `forge status` (D50)».
- **Impacto:** Dos paquetes reclaman el mismo entregable; P3.3 puede rehacerlo o darlo por hecho sin test.
- **Propuesta:** Quitar la línea de P3.3 (ya entregado en P2.5) o dejarla como «comprobar que sigue funcionando con el cierre real».
- **Verificación:** Los recordatorios desde el día 25 en la statusline y forge status se entregan en P2.5 (phase-2:110, phase-2:113) y se repiten como entregable en P3.3 (phase-3:34).

### F195 · P3.4 no cabe en una sesión
`docs/phases/phase-3.md:44` · P4 · inviable · **corregir-doc** · P3.4 tamaño

- **Evidencia:** phase-3.md:44-47: 2 vistas materializadas con reglas de entrega y medianas, 3 endpoints (dashboards/work-items, unit, ampliación de home), 5 reglas de notas, v_context_limits, 3 pantallas (/work-items, /work-items/:id, Tu trabajo completo con trazo, banda y notas al margen) y la línea del comentario de la PR; aceptación (:48) con 10 comprobaciones
- **Impacto:** Se cortaría entre los read models y la SPA, y P3.2 depende de que esto esté completo.
- **Propuesta:** Dividir: P3.4a read models + reglas + API (con tests); P3.4b SPA de Issues, ficha y Tu trabajo completo + línea de la PR.
- **Verificación:** Es una cuestión de juicio, pero el alcance es claramente grande: 2 vistas materializadas, 3 endpoints, 5 reglas, 3 pantallas, la línea de la PR y 10 comprobaciones.

### F196 · La verificación de server-env-setup en Remote-WSL está asignada a P1.5 en la fase y a P1.6 en Dudas
`docs/progress.md:79` · P4 · contradiccion · **corregir-doc** · Comprobación (c) Remote-WSL

- **Evidencia:** phase-1.md:75 (P1.5) «Primero (...) (c) server-env-setup en Remote-WSL»; progress.md:78 «[ ] P1.5 · (...) (c) server-env-setup en Remote-WSL»; progress.md:79 «[ ] P1.6 · Verificar que VS Code Remote-WSL ejecuta server-env-setup»
- **Impacto:** Dos paquetes se creen responsables (o ninguno) de una verificación que decide si Remote-WSL entra en el MVP.
- **Propuesta:** Dejarla solo en P1.5 (que aplica el plan D76) y quitar la línea de P1.6 en Dudas, o fusionarlas en una.
- **Verificación:** La misma verificación de server-env-setup en Remote-WSL está asignada a P1.5 (phase-1:75 y progress:78 punto c) y otra vez a P1.6 (progress:79).

## Descartados en la verificación

- F024 · duplicado (de F023) · Tarea Redmine movida o borrada, proyecto archivado y entrada de Forge borrada a mano: sin tratamiento — El núcleo (tarea Redmine borrada o movida sin tratamiento) es el de F023. Añade el proyecto archivado (también en F061) y la entrada [Forge] borrada a mano en Redmine, para la que tampoco hay regla de PUT/DELETE con 404.
- F025 · refutado · No se sabe si las horas ya imputadas se piden a Redmine en vivo o salen de la sync — Resuelto en 04-acl.md:339: hay una llamada propia GET /time_entries.json?user_id=me&from&to, «Solo lectura», para el aviso de jornada. project_time_entries (07:151) solo cubre proyectos del catálogo, así que hace falta la consulta personal. No hay ambigüedad.
- F046 · duplicado (de F045) · FX del día aún no publicado: ni qué se usa ni si se revalora al llegar; la fecha de priceAt sin zona — El mismo hueco (FX del día aún no publicado y su revaloración). Solo añade que la fecha de priceAt no tiene zona (03:60).
- F053 · duplicado (de F052) · No hay transición para dar de baja a una persona ni para retirar dispositivos que no vuelven — El mismo hueco: no hay transición de baja de persona ni de retirada de dispositivos que no vuelven.
- F054 · duplicado (de F052) · Persona que se va del equipo: deactivated_at sin flujo y su clave Redmine se sigue usando — La misma baja de persona sin flujo. Añade que su clave Redmine sigue sirviendo para leer horas del proyecto (D52) y el caso de un keycloak_sub nuevo.
- F057 · duplicado (de F056) · Proyecto archivado: semántica y efecto en sus tareas sin definir — El mismo hueco: proyecto archivado sin semántica ni efecto sobre sus tareas.
- F059 · duplicado (de F015) · Repo renombrado o transferido, issue transferida y rama renombrada rompen la imputación sin aviso — El mismo hallazgo: repo renombrado o transferido, issue transferida y rama renombrada sin tratamiento ni webhooks.
- F061 · duplicado (de F023) · Tarea Redmine borrada o movida de proyecto y proyecto Redmine archivado sin tratar — Tarea borrada o movida y proyecto archivado en Redmine: es lo mismo que F023 y F024.
- F069 · refutado · Regla de alta de modelos y de su api_price_provider sin definir — Ya está resuelto en otros documentos. La regla de api_price_provider está en 06:32 (Anthropic→anthropic, OpenAI→openai, LiteLLM→tensorx). El alta es «models.dev + confirmación manual, al aparecer alias nuevo» (06:28). El id canónico es vendor/model (03:17). Y la ambigüedad está cubierta en phase-2.md:11 (ModelAlias «auto por coincidencia con models.dev; pending si ambigua»).
- F071 · duplicado (de F070) · Contexto activo por persona o por dispositivo, y sin fin por defecto — Dice lo mismo que F070: contexto por persona o por dispositivo, y sin fin por defecto.
- F073 · refutado · El estado confirmado vive en tres sitios de dos módulos — La duplicación es deliberada y responde a los límites entre módulos. timesheets depende de attribution, no al revés (03:50), así que attribution necesita su propio registro (confirmed_days, que «lo registra timesheets con confirmDay», 07:118 y 03:60). frozen_at es por uso: sirve para los usos que llegan tras confirmar (05:80). No son tres verdades sin dueño.
- F076 · duplicado (de F075) · El snapshot no guarda horas, PR ni usos sin precio, que el informe de un mes cerrado necesita — El mismo hallazgo que F075, con las mismas citas.
- F087 · duplicado (de F088) · La cola no define errores de lote (401/403/4xx) y dead_letter no tiene salida — Los errores de lote (401/403/4xx) coinciden con F088. La salida de dead_letter es F090.
- F089 · duplicado (de F088) · El CLI solo borra de la cola los `accepted`; la API también responde `duplicated` y `superseded` — Es un subconjunto de F088 (duplicated y superseded).
- F093 · duplicado (de F091) · minCliVersion: origen, aplicación y ventana de compatibilidad sin definir — Su núcleo (de dónde sale minCliVersion) es F091. Añade la ventana de compatibilidad y si se rechaza la ingesta de un CLI antiguo, que conviene anotar junto a F091.
- F096 · duplicado (de F072) · Asignación manual sin deshacer — La misma falta de deshacer la asignación manual.
- F097 · refutado · Validaciones de entrada de acciones sin especificar — Las reglas de validación de campo van en contracts/openapi.yaml, que 09:5 declara fuente de verdad (P1.1). El caso relevante, un valid_from en un mes cerrado, ya lo resuelve la invariante 7 (03:76): los cambios de precio solo afectan a periodos abiertos. El resto (rango de minutos, until) es detalle del contrato.
- F112 · duplicado (de F111) · Caducidad del refresh token offline, usuario deshabilitado y `deactivated_at` sin definir — El mismo hueco de la caducidad del refresh offline. Añade que no se dice de dónde sale persons.deactivated_at, lo que conviene anotar con F111.
- F120 · refutado · Nadie se entera de que el servidor está caído — Es una decisión de alcance: sin stack de observabilidad en el MVP (10:47) y sin alertas por email ni Teams (D50, D105). Además, el daemon es offline-first (08:32), así que una caída no pierde datos.
- F122 · duplicado (de F114) · «Rotación por `key_version`» pero solo existe una variable `ENCRYPTION_KEY` — El mismo hallazgo: key_version con una sola ENCRYPTION_KEY.
- F128 · duplicado (de F083) · «Últimos 6 meses cerrados» y «tras el despliegue de Forge» no tienen fecha definida — La fecha de despliegue es F083. Lo nuevo, «últimos 6 meses cerrados» (meses naturales o periodos con status closed), conviene resolverlo junto a F083.
- F139 · refutado · Un CLI por debajo del mínimo «no recibe relecturas» frente a «se actualiza y la ejecuta» — No es una contradicción. 08:75 describe la actualización automática y 11:173 el estado que se observa cuando esa actualización no se ha producido (el dispositivo sigue informando una versión por debajo de minCliVersion). Como mucho, el texto «no recibe relecturas» es impreciso.
- F144 · duplicado (de F134) · «Horas en Redmine frente a las estimadas» de una issue no tiene fuente: horas y estimación son de la tarea, no de la issue — Es el mismo problema que F134: las horas y la estimación de Redmine son de la tarea, no de la issue.
- F149 · duplicado (de F150) · «Quitar» la clave Redmine no tiene endpoint — La falta de un endpoint para «Quitar» la clave ya está dentro de F150.
- F155 · duplicado (de F154) · D15 decide LiteLLM JSON como fallback de precios, pero no hay ACL, job ni paquete — Es el mismo hueco del fallback LiteLLM JSON de D15.
- F168 · refutado · P1.6 ejecuta y confirma peticiones de relectura sin un formato definido; el servidor llega en P2.4d — resync_requests tiene id (07:20-22) y P1.3a define la respuesta del heartbeat en openapi antes de P1.6. Que la confirmación vaya por id se deduce del modelo de datos. Que falte 09 en el «Lee» de P1.6 es menor.
- F170 · refutado · La aceptación de P1.6 exige pruebas manuales en Windows, macOS y WSL sin procedimiento ni checklist — La checklist de progress.md:106-113 ya tiene columnas por SO para «forge update» y «Servicio tras reinicio y tras matar el proceso», y la verificación de WSL está en Dudas (progress:78-79). Que la tabla esté etiquetada como P1.7 es un detalle menor.
- F174 · refutado · P2.1 pide «la navegación con sus contadores», pero los datos y otros paquetes los añaden después — Se lee sin problema que P2.1 monta la navegación con el hueco para los contadores de GET /me, y que cada paquete posterior añade el suyo explícitamente (phase-2:79, 80, 101). No hay ambigüedad real.
- F183 · refutado · «Genera aviso» no se puede comprobar en P2.3c: los avisos se muestran en P2.4b y P2.4d — Se puede comprobar en P2.3c sin la UI: el aviso queda en work_items.charge_code_error (07:41, 04:367) y el test puede verificar ese campo y que no se imputa.
- F186 · duplicado (de F153) · El paso «recuperación del mes» de Primeros pasos tiene que completarse solo, pero ningún dato dice que el backfill terminó — Es la misma falta de señal de fin del backfill para el paso de Primeros pasos.
- F187 · duplicado (de F140) · No se definen los motivos de los pendientes de los barridos, de los que depende «sin motivo conocido > 1 h» — Es la misma falta de una lista de motivos de pendiente de la que depende «sin motivo conocido».
- F189 · refutado · «Toast de contexto» no dice si incluye el aviso de contexto alto ni de dónde saldría el % — «Contexto» se refiere al contexto de imputación (tarea), no al de la ventana: forge context devuelve la tarea resuelta (08:16) y 11:186 lista el contenido del toast. 11:63 y 11:185 dejan el aviso de contexto alto solo para la statusline.
- F192 · duplicado (de F191) · Los recordatorios de cierre desde el día 25 en statusline y forge status son entregable de P2.5 y también de P3.3 — Es el mismo solapamiento P2.5/P3.3 de los recordatorios de cierre.
- F193 · duplicado (de F145) · P3.3 exige «marcar que se entiende» y la dirección visual dice que no hay casilla; el contrato de `POST /periods/{p}/close` no lo define — Es la misma contradicción sobre la casilla de aceptación al cerrar con días sin confirmar.
- F194 · duplicado (de F134) · La ficha y mv_work_units piden horas de Redmine por issue, pero Redmine solo da horas por tarea, que comparten varias issues — Es el mismo problema de las horas de Redmine por issue cuando Redmine solo las da por tarea.
