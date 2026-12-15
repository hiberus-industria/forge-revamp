# F2 · Valoración e imputación

Resultado: cada consumo tiene unidades, coste y tarifa API en €; el catálogo llega desde Redmine; cada uso se imputa a una tarea Redmine (solo por la rama, vía issue de GitHub y su campo «Redmine»; si no, asignada en «Horas», D85) y cada persona confirma su día en «Horas», que envía las horas a Redmine; Tu trabajo muestra sus issues y su gasto del mes; statusline y toast. **Al terminar: despliegue a los 7** (D27).

## P2.1a · SPA base

**Objetivo:** SPA con login, tema y navegación, servida por la API. Empieza tras P1.3a (D102).
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ SPA, § Navegación, principios UX), `10-cross-cutting.md` (§ Seguridad (fila SPA)), `DESIGN.md`, `docs/design/tokens.md`, `docs/design/visual-direction.md` y `docs/design/prototype/README.md`.
**Entregables:**
- `web/`: Vite + React + TanStack Router/Query + shadcn/ui + Tailwind, tema de `DESIGN.md` en claro/oscuro, navegación de D95 con sus contadores (`GET /v1/me`), pantallas vacías con estado explicativo, login OIDC PKCE (tokens en memoria) y Tu trabajo con el nombre de la persona. Servida como estáticos por la API, con las cabeceras de seguridad de `10`.
- La SPA entra en el AppHost (`addViteApp`, D129) con el cliente `forge-web` del realm `forge-dev`, y la imagen la incluye al publicar. **Decide al empezar:** si la SPA emite trazas del navegador (OpenTelemetry web, D130) o solo propaga `traceparent` hacia la API.
**Aceptación:** login en `https://forge.devhi.com.es` muestra el nombre; sin rol de manager, el menú no muestra Catálogo ni Salud; las respuestas llevan la CSP; tras recargar la página se renueva la sesión sin guardar tokens en `localStorage`.
**Fuera de alcance:** pricing, pantallas con datos.

## P2.1b · Pricing

**Objetivo:** las fuentes de referencia fechadas (precios, FX, precio por crédito) y su parte de Catálogo.
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ API REST (modelos y suscripciones), pantalla Catálogo), `06-valuation.md` (§ suscripciones, datos de referencia, seed), `04-acl.md` (§ ACL de precios y tipos de cambio), `07-data-model.md` (§ pricing), `DESIGN.md`, `docs/design/visual-direction.md` (§ Catálogo).
**Decide al empezar** (auditoría, `python3 tools/doc-audit/show.py <id>`): F014 (ningún timeout ni política de reintentos definidos para Redmine, GitHub, models.dev, BCE, Keycloak ni CLI→API); F029 (`valid_from` de un cambio detectado tarde y modelos o proveedores que desaparecen de models.dev sin regla) — riesgo a aceptar o mitigar; F100 (transiciones del alias de modelo incompletas y solo se listan los pending); F176 (no se define cómo se hace la coincidencia automática de alias, ni quién crea los alias de lo ingerido ni quién rellena usage_events.model_id). Cada decisión se anota como nueva D en `decisions.md`.
**Entregables:**
- Módulo `pricing` (completa `subscriptions`, creada en P1.3a): `Model` (con `context_window` de models.dev, D91), `ModelAlias` (auto por coincidencia con models.dev; `pending` si ambigua; `unpriced`, D58), `PriceVersion`, `FxRate`, `UnitPrice` (precio por crédito fechado de las suscripciones `credits`, D81).
- ACL `integrations/modelsdev` y `integrations/ecb` (traductores puros + fixtures). Job `pricing.snapshot` diario + carga inicial (precios con `valid_from` = consumo más antiguo; FX con `eurofxref-hist.xml` desde esa fecha y relleno de huecos con el de 90 días).
- API `/v1/model-aliases`, `/v1/subscriptions` (+ `unit-prices`) + seed. SPA, en Catálogo: modelos sin identificar en «Por decidir»; pestaña Suscripciones con el precio por crédito. Los canales siguen siendo el seed de P1.3a, sin pantalla (D96).
**Aceptación:** `priceAt` devuelve la versión vigente en una fecha pasada; alias `claude-sonnet-5-5-20261015` → `anthropic/claude-sonnet-5.5`; `unitPriceAt` devuelve el precio vigente en una fecha pasada; tras la carga inicial no hay días sin FX desde el consumo más antiguo.
**Fuera de alcance:** valoración de eventos.

## P2.2a · Valoración por consumo (servidor)

**Objetivo:** implementar las fórmulas de `06-valuation.md` y valorar todo lo ingerido.
**Lee:** `AGENTS.md`, `06-valuation.md` (completo), `03-domain.md` (§ invariantes, § Bounded contexts), `07-data-model.md` (§ periods, § valuation).
**Decide al empezar** (auditoría, `python3 tools/doc-audit/show.py <id>`): F045 (el uso de hoy antes de que el BCE publique (≈16:00 CET) no tiene regla de FX); F051 (no se define dónde ni cuándo se redondean importes (por evento o por agregado)); F140 (los motivos de un uso sin valorar no están enumerados, y falta el caso del FX de hoy). Cada decisión se anota como nueva D en `decisions.md`. Decididas: D141, D142, D144; y el patrón de los barridos, D143.
**Entregables:**
- Módulo `periods` (D115): tabla `periods` y `isClosed(period)`; todos los meses abiertos hasta P3.3.
- Módulo `valuation`: `valueEvent` (puro) según la unidad de la suscripción (créditos × precio por crédito, o USD medidos, D81), `tokensCost` con tramos y *fast mode*, motivos de un uso sin valorar (D144).
- Comprobar al empezar que models.dev publica precios > 0 para `github-copilot` (Copilot calculado por tokens, agente Claude vía proxy); si no, usar `api_price_provider` y anotarlo en `progress.md`.
- Job `valuation.value` como **barrido** (D102, D143): valora por lotes todo consumo sin valoración vigente, leyendo la lista de cambios de `usage` con su cursor; la ingesta lo despierta (cola `stately`) y un cron lo lanza cada 5 min. Al desplegar, valora todo lo ingerido desde F1. Vista `reporting.v_event_costs` solo con la valoración (evento × valoración en EUR); P2.3b la amplía con `LEFT JOIN` a la imputación y el catálogo.
- Usar lo que deja P2.1b: `pricing.resolveModel({raw, toolKind, subscriptionId})` (crea los alias, D139) y `pricing.reference` (`priceAt`, `unitPriceAt`, `publishedFxAt`). Revalorar los meses abiertos al decidir un alias o cambiar un precio por crédito (D117, D140, D143) y dar a Catálogo el efecto de cada modelo por decidir («N usos sin valorar», D144).
**Aceptación:** tests de dominio: Copilot con `credits` reportados, Copilot calculado por tokens, cambio de precio por crédito a mitad de mes (cada uso con el de su fecha), fast mode (D57), Claude Ent con y sin coste reportado, LiteLLM con coste 0 → `fallback_price_provider`, el coste de un uso no cambia al llegar otros usos del mismo mes, FX de fin de semana; consumos ingeridos antes de desplegar el paquete quedan valorados sin pasos manuales; repetir el barrido no cambia nada; un uso cuya transacción confirma después de otra más nueva no se pierde.
**Fuera de alcance:** cierre (F3); «Tu gasto» (P2.2b).

## P2.2b · Tu gasto del mes

**Objetivo:** que cada persona vea en Tu trabajo lo que lleva gastado este mes. Sale de dividir P2.2 (2026-12-11).
**Lee:** `AGENTS.md`, `06-valuation.md` (§ Conversión a EUR, D141, D142), `07-data-model.md` (§ Vistas de lectura), `09-api-spa.md` (§ Dashboards, `/`), `11-insights.md` (§ Tu gasto del mes), `DESIGN.md`, `docs/design/visual-direction.md` (§ Tu trabajo: «Tu gasto»).
**Entregables:**
- `GET /v1/dashboards/home`, solo la parte de gasto: gasto del mes por día y por suscripción (de `reporting.v_event_costs`), total y previsión lineal a fin de mes (D82); el mes de hoy si la semana es la actual y, si no, el mes de su domingo. El resto de Tu trabajo (issues, notas de la semana, día pendiente) llega con P2.4b y P3.4b.
- Tu trabajo: hoja «Tu gasto en <mes>» (gasto diario, total, previsión lineal a fin de mes y coste por suscripción, D82). Hasta P2.4a1 no hay días confirmados: todos se dibujan sin confirmar. Los importes se redondean al presentar (D142).
**Aceptación:** con usos valorados en local, la hoja muestra el total del mes igual al redondeo de la suma exacta de `v_event_costs`; la previsión es lineal; sin rojo; claro, oscuro y móvil.
**Fuera de alcance:** el resto de Tu trabajo.

## P2.3a1 · Catálogo y Redmine en el servidor

**Objetivo:** catálogo prerrellenado desde Redmine (D68), en el servidor. Sale de dividir P2.3a (2026-12-11).
**Lee:** `AGENTS.md`, `03-domain.md` (§ catálogo, invariantes), `05-attribution.md` (§ destino único), `04-acl.md` (§ Redmine), `07-data-model.md` (§ identity, catalog), `09-api-spa.md` (§ catálogo).
**Decidido al empezar:** F012 → D146 (sincronización cada hora, horas del mes actual y el anterior); F056 → D147 (descartar candidatos y archivar proyectos).
**Entregables:**
- Módulo `catalog`: `Client`, `Project`, `Repository`, `ChargeCode`, `WorkItem` (alta manual para tests); seed del cliente interno "Hiberus Industria 5.0" (D78; sus proyectos llegan de Redmine).
- `integrations/redmine` (lectura): `GET/PUT/DELETE /v1/me/credentials/redmine` (cifrada con el anillo `FORGE_ENCRYPTION_KEYS`; valida con `/users/current.json` y fija el usuario de Redmine de la persona, D116; el email debe ser el de la persona, D120), `GET /v1/redmine/candidates`, `PATCH /v1/redmine/candidates/{id}` (descartar, D147), `POST /v1/catalog/redmine-sync` («Sincronizar», con la hora de la última pasada de `sweep_runs`), `GET/POST/PATCH /v1/projects` (alta de un candidato con su cliente, cambio de cliente y archivo), job `catalog.syncRedmine` (D146: proyectos, miembros, tareas abiertas y cerradas con sus horas estimadas (D90), horas de todo el proyecto, D52).
- API `/v1/clients` (alta, renombrar, archivar/recuperar; D86).
**Aceptación:** una clave cuyo email no es el de la persona → 422; tests de ACL Redmine con fixtures (tarea que pasa a cerrada → `closed` y sus work items con `charge_code_error = closed`; tarea borrada → `deleted_at`; tarea movida a otro proyecto del catálogo → `project_id` nuevo y aviso de recálculo; miembro que desaparece → se borra; entrada de horas borrada → `deleted_at`; D119); un proyecto Redmine nuevo aparece como candidato hasta que un manager le asigna cliente o lo descarta; no se puede archivar un cliente con proyectos ni el cliente interno; nombre de cliente duplicado → 409.
**Fuera de alcance:** la SPA y el CLI (P2.3a2); mover los usos de días sin confirmar a «Sin tarea» (el recálculo llega con P2.3b: catalog ya avisa de las partidas que cambian); «Horas», GitHub.

## P2.3a2 · Catálogo en la SPA y clave de Redmine en `forge setup`

**Objetivo:** que un manager decida el catálogo desde Catálogo y que cada persona deje su clave de Redmine al instalar. Sale de dividir P2.3a (2026-12-11).
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ catálogo; pantalla Catálogo), `08-cli.md` (§ setup), `DESIGN.md`, `docs/design/visual-direction.md` (§ Catálogo), `docs/design/prototype/` (Catálogo), `contracts/openapi.yaml` (`/v1/clients`, `/v1/projects`, `/v1/redmine/*`, `/v1/me/credentials/redmine`).
**Entregables:**
- SPA `/catalog`: «Por decidir» con los proyectos de Redmine sin cliente (select de clientes y «Asignar»; «Descartar», D147) junto a los modelos sin identificar; «El catálogo» con la hora de la última sincronización y «Sincronizar»; pestañas Clientes (primera: alta, renombrar, archivar/recuperar, D86) y Proyectos (por cliente: tareas abiertas, personas; cambiar cliente y archivar).
- Paso «clave Redmine» en `forge setup` (posponible): pide la clave, la envía con `PUT /v1/me/credentials/redmine` y explica el 422 (email de otra persona) y el 503 (servidor sin Redmine).
**Aceptación:** con el servidor local y un Redmine falso o el real (`FORGE_REDMINE_URL`), un manager da de alta un candidato con su cliente y el contador de Catálogo baja; descartar y recuperar; renombrar con nombre duplicado muestra el error en línea; claro, oscuro y móvil; `forge setup` guarda la clave y `forge doctor` no se queja.
**Fuera de alcance:** el uso del mes por cliente o proyecto y el importe «sin cliente» de cada candidato (necesitan la imputación, P2.3b); Ajustes › Cuenta (P2.4b).

## P2.3b · Motor de imputación

**Objetivo:** resolución determinista de cada consumo.
**Lee:** `AGENTS.md`, `03-domain.md` (§ invariantes, § Bounded contexts), `05-attribution.md` (§ destino único, cadena, algoritmo, recálculo), `07-data-model.md` (§ attribution, § Vistas de lectura (`v_event_costs`)). Amplía `v_event_costs` con la imputación. Los periodos cerrados se consultan con `periods.isClosed` (D115).
**Entregables:**
- Módulo `attribution`: `resolve(event)` puro según `05`: congelado y dos partes independientes, issue (análisis) y tarea (contabilidad) (D98); una sola tarea por imputación, sin reglas ni repartos (D85); `assign` (a tarea o a work item), `confirmDay`/`reopenDay` (congelado D70); `attribution.resolve` como barrido (D102: todo consumo sin imputación vigente, también lo de F1) y `attribution.recompute` con ámbito mínimo; respeto de periodos cerrados y días confirmados.
**Aceptación:** tests de dominio: rama vinculada a una issue con tarea → esa tarea y su issue; issue sin tarea → sin resolver con `workItemId`, y se resuelve al darle tarea; sin rama ni asignación → sin resolver; una asignación manual gana al contexto activo y a la rama; asignar a una issue sin tarea no resuelve; un uso de un día confirmado no se mueve al cambiar la tarea de su issue y sí tras reabrir el día; una asignación de hoy no afecta a usos de otros días del mismo repo; el recálculo solo toca lo afectado; asignar a mano una tarea a un uso de la rama `56-x` conserva la issue #56, y con `forge use` en una tarea el uso va a esa tarea y sigue contando en la issue (D98); `feat/152-x` resuelve la issue #152 y `release/2026-12` no.
**Fuera de alcance:** «Horas», GitHub.

## P2.3c · GitHub: issues, ramas y campo Redmine

**Objetivo:** cerrar la cadena rama → issue → tarea para que la imputación sea automática desde el despliegue (D37, D67, D75, D85).
**Lee:** `AGENTS.md`, `04-acl.md` (§ GitHub), `05-attribution.md` (§ cadena, algoritmo paso 3, § Recálculo), `07-data-model.md` (§ catalog), ADR-10.
**Decide al empezar** (auditoría, `python3 tools/doc-audit/show.py <id>`): F027 (no se dice cómo se descubre a tiempo el vínculo rama→issue: el webhook `create` no lo trae); F121 (sin entorno de preproducción para la GitHub App ni para Redmine) — riesgo a aceptar o mitigar. Cada decisión se anota como nueva D en `decisions.md`.
**Entregables:**
- `integrations/github` (Octokit + GraphQL): auth de App, webhooks con HMAC, deduplicados por `X-GitHub-Delivery` y que solo disparan la relectura del recurso (D121) (`issues`, incluidos `transferred` y `deleted`; `create`; `repository`, `renamed` y `transferred`; `projects_v2_item`; D118), traductores con fixtures y sincronización periódica de respaldo.
- Repos: `github_id`, `aliases` y `default_branch` desde los payloads y la sync (D75, D118).
- Sync de `WorkItem` (con tipo, etiquetas, cierre, motivo y reaperturas, D90) y ramas vinculadas (`linkedBranches`) y creación de ramas desde el webhook `create` en `branches` (D122).
- Lectura del campo numérico "Redmine" (D67) → validación contra el catálogo → `WorkItem.chargeCodeId` → `attribution.recompute` (los usos pendientes de esa issue se resuelven solos si su día no está confirmado); valor inválido → aviso en «Horas» de quien trabajó en la issue y en `/admin/health`.
**Aceptación:** tests de ACL con fixtures; un uso con el `origin` de antes de renombrar el repo se imputa igual, una issue transferida conserva su coste y una borrada conserva sus usos (D118); una rama vinculada a una issue con campo "Redmine" válido resuelve sus usos a esa tarea y esa issue; cambiar el campo de una issue recalcula sus consumos no confirmados; rellenar el campo de una issue sin tarea resuelve sus usos pendientes; un id inexistente o de una tarea cerrada genera aviso y no imputa; un webhook repetido no duplica.
**Fuera de alcance:** PRs y coste por PR (P3.1), `forge branch` (backlog).

## P2.4a1 · «Horas» en el servidor

**Objetivo:** calcular el día de cada persona y confirmarlo (D62, D71, D72).
**Lee:** `AGENTS.md`, `05-attribution.md` (§ revisión diaria: «Horas», § horas sugeridas), `decisions.md` (D108), `07-data-model.md` (§ timesheets, `confirmed_days`), `09-api-spa.md` (§ API REST (Horas, Contexto activo, Calendario)).
**Decide al empezar** (auditoría, `python3 tools/doc-audit/show.py <id>`): F010 (carrera entre congelar un día y un recálculo o barrido en curso); F034 (concurrencia en confirmar día, editar minutos y cerrar mes sin regla); F037 (usos nuevos, asignar y editar horas en un día ya confirmado no tienen efecto definido); F038 (ventanas que cruzan medianoche, y conflicto entre el mínimo de 0,25 h por línea y el tope del día); F070 (contextos activos solapados y ámbito por dispositivo sin reglas); F072 (no se puede deshacer una asignación manual); F078 (ciclo de vida de las líneas del día sin definir y confirmación guardada en tres sitios). Cada decisión se anota como nueva D en `decisions.md`.
**Entregables:**
- Módulo `timesheets`: ventanas por persona-día (D72), una línea por tarea con desglose por issue (D71), grupos "sin tarea" del día (repo y rama, o carpeta), recientes y tareas asignadas para el selector, confirmar (registra en `attribution` con `confirmDay`) / reabrir, usos nuevos tras confirmar, aviso de jornada (jornada del día según el calendario laboral, D84, D108, + horas ya imputadas en Redmine).
- `WorkCalendar` en `shared/kernel` y su carga en `main/` desde `server/config/work-calendar/*.yaml` (D108), con validación Zod del fichero. `GET /v1/work-calendar?year`.
- API `/v1/me/timesheets…` (líneas, "Sin tarea" agrupado, `assign`, `confirm`, `reopen`), `/v1/me/assign-targets` (tareas Redmine e issues de GitHub) y contexto activo (`POST/DELETE /v1/me/active-context` con `attribution.setActiveContext`/`clearActiveContext`).
**Aceptación:** test del calendario: con `2026.yaml`, las horas de cada mes coinciden con `expected_monthly_hours` (1.976 h al año), el 15 de agosto (sábado festivo) y el 4 de julio (sábado en intensiva) dan 0 h, el 13 de octubre da 7 h y el 2.º día laborable de enero de 2026 es el 5; tests de ventanas (uso aislado = 0,25 h; alternar entre dos tareas no suma más que el tiempo real); no se puede confirmar con usos sin tarea; un contexto activo nuevo cierra el anterior.
**Fuera de alcance:** envío a Redmine, SPA.

## P2.4a2 · Envío de horas a Redmine

**Objetivo:** llevar las horas confirmadas a Redmine sin duplicados (D70, D87).
**Lee:** `AGENTS.md`, `05-attribution.md` (§ revisión diaria: «Horas»), `04-acl.md` (§ ACL de Redmine, reconciliación), `07-data-model.md` (§ timesheets (`time_entry_exports`), § identity (`credentials`)), `grilling/decisions.md` (D120).
**Decide al empezar** (auditoría, `python3 tools/doc-audit/show.py <id>`): F033 (clave Redmine revocada o regenerada y horas pendientes al añadir la clave: comportamiento no definido); F036 (carrera entre un export en vuelo y reabrir/reconfirmar el día); F079 (el export de horas (pending|sent|failed|deleted) no tiene transiciones definidas). Cada decisión se anota como nueva D en `decisions.md`.
**Entregables:**
- Exportación a Redmine con el job `timesheets.export` (`TimeEntrySink`): una entrada por tarea-día sin actividad (la pone Redmine, D87), reconciliación por el marcador `[Forge]`, `PUT`/`DELETE` al reconfirmar.
- Disparadores de `timesheets.export`: confirmar o reabrir un día, guardar la clave y un cron horario para las entradas `pending`/`failed`; un 401 marca la clave como inválida (`credentials.invalid_at`).
**Aceptación:** dos issues con la misma tarea → una entrada; dos issues con tareas distintas → dos entradas; confirmar dos veces no duplica en Redmine; un fallo sin respuesta + reintento no duplica (reconciliación); reabrir y cambiar horas actualiza la entrada de Forge y no toca las entradas manuales. Con la clave inválida no se envía nada y, al guardar otra, se envían las pendientes.
**Fuera de alcance:** SPA.

## P2.4b · Horas, Tu trabajo y Ajustes en la SPA

**Objetivo:** que cada persona revise y confirme su día en un minuto.
**Lee:** `AGENTS.md`, `05-attribution.md` (§ revisión diaria: «Horas»), `09-api-spa.md` (§ navegación; pantallas Tu trabajo, Horas y Ajustes; principios UX), `10-cross-cutting.md` (§ privacidad), `DESIGN.md`, `docs/design/visual-direction.md` (§ Tu trabajo, Horas, Ajustes, el trazo de la issue), `11-insights.md` (§ 5 titulares de Tu trabajo y Ajustes, § 7 estados de dispositivo).
**Decidido al empezar:** D164 (F159), D165 (F185), D166 (F052) y D167 (envío rechazado en el contador de Horas); F095 ya estaba en D162. **Auditoría original** (`python3 tools/doc-audit/show.py <id>`): F095 (la clave Redmine no tiene estados inválida ni quitada); F159 (no se define si la cuenta atrás es en días naturales o laborables, ni qué pasa del día 1 al objetivo); F185 (la SPA de P2.4b necesita datos que no construye ningún paquete anterior); F052 (baja de una persona y revocación de sus dispositivos sin actor ni vía). Cada decisión se anota como nueva D en `decisions.md`.
**Entregables:**
- SPA `/timesheet` (pestañas de la semana, una línea por tarea con de dónde viene, "Sin tarea" con asignación por grupo y recientes, atajos, hoja del mes, aviso de usos nuevos tras confirmar).
- Tu trabajo (`/`): titular de la semana, cuenta atrás al cierre desde el día 25 (`close`, D100, D164), «Confirmar <día>» si hay uno pendiente y hoja «Tus issues» con el trazo de sesiones de cada issue en curso y entregada y su coste (los hitos de la PR, lo normal de su tipo y las notas de la semana llegan en P3.4b). Contador de días sin confirmar en Horas.
- `/settings`: pestañas Cuenta (clave Redmine con usuario, «Cambiar clave» y «Quitar»; jornada y calendario del año con `GET /v1/work-calendar`, D108), Dispositivos (con el estado de cada herramienta: leyendo, versión no probada o en pausa y qué pasa con sus datos, D104) y **Privacidad** (D59, D79); contador de Ajustes en el menú (dispositivos sin conexión, recolectores en pausa o falta de clave).
**Aceptación:** e2e (Playwright, con los usuarios de prueba del realm de desarrollo): un uso con issue y tarea aparece ya en la línea de su tarea; un uso de una issue con campo «Redmine» inválido sale en «Sin tarea» con el aviso «la issue #56 no tiene tarea Redmine» (D67); dos usos en `main` del mismo repo forman un grupo "Sin tarea" → asignar el grupo a una tarea → confirmar → un recálculo no lo mueve; al día siguiente, un uso en ese mismo repo vuelve a aparecer "Sin tarea" (no se recuerda); la tarea recién usada sale primero en el selector; con un día sin confirmar, el contador de Horas y la acción principal de Tu trabajo llevan a ese día.
**Fuera de alcance:** Issues, ficha, notas de la semana, Proyectos y Equipo (F3); Primeros pasos (P2.4c); Salud (P2.4d).

## P2.4c · Primeros pasos

**Objetivo:** que una persona instale y conecte Forge sola, antes del despliegue (D27, D102).
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ pantalla Primeros pasos; API: Dispositivos), `08-cli.md` (§ instalación, § daemon: heartbeat), `DESIGN.md`, `docs/design/visual-direction.md` (§ Primeros pasos, § Estados vacíos y avisos).
**Decide al empezar** (auditoría, `python3 tools/doc-audit/show.py <id>`): F104 (el estado de Primeros pasos no se guarda y la recuperación del mes no tiene señal de fin); F153 (el paso «Tu mes» y el recordatorio de pasos pendientes no tienen señal: el servidor no sabe cuándo termina el backfill). Cada decisión se anota como nueva D en `decisions.md`.
**Entregables:**
- SPA `/onboarding`: los cuatro pasos de `visual-direction.md`, que avanzan solos con el primer heartbeat, la clave de Redmine y la recuperación del mes; se abre en el primer acceso sin dispositivos; «Terminar más tarde» lleva a Tu trabajo.
**Aceptación:** e2e: una persona sin dispositivos entra en `/onboarding` y, al llegar un heartbeat simulado, el paso de instalación se completa solo; con la clave ya guardada desde `forge setup`, el paso de Redmine sale hecho.
**Fuera de alcance:** Salud (P2.4d).

## P2.4d · Salud

**Objetivo:** que los managers vean si se están perdiendo datos y puedan pedir una relectura, antes del despliegue (D102, D104, D105).
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ API: Salud, Dispositivos, Yo; navegación; pantalla Salud), `07-data-model.md` (§ identity: `device_status`, `resync_requests`; § shared (`sweep_runs`)), `04-acl.md` (§ Cambios de formato), `10-cross-cutting.md` (§ observabilidad propia), `DESIGN.md`, `docs/design/visual-direction.md` (§ Salud), `11-insights.md` (§ 7 estados de dispositivo).
**Decide al empezar** (auditoría, `python3 tools/doc-audit/show.py <id>`): F055 (las peticiones de relectura no caducan, no se cancelan y no tienen estado de fallo); F119 (salud no muestra el estado de GitHub (webhooks, instalación de la App), Redmine, models.dev ni BCE más allá de «trabajos fallidos»); F138 (el umbral de 48 h sin heartbeat salta cada fin de semana y en WSL apagado). Cada decisión se anota como nueva D en `decisions.md`. Decididas: D170, D171 y D172.
**Entregables:**
- `GET /v1/admin/health` (manager): las cinco hojas de D105 (recolección por harness y versión con los días que quedan antes de perder datos, relecturas y su avance, dispositivos, imputación, servidor con trabajos fallidos, último barrido y, desde el 1 de noviembre, el aviso de calendario laboral del año siguiente sin cargar, D108).
- `POST /v1/admin/resync-requests` (manager, D104): crea una petición por dispositivo con ese harness (y versión) en su último heartbeat (`resync_requests`, `resync_request_devices`); el heartbeat la entrega y registra cuándo se hizo.
- Servidor: también `pricing.snapshot` (en `sweep_runs`), sus jobs `failed` (D138) y los proveedores de respaldo de las suscripciones que models.dev ya no publica (`catalog_models.last_seen_on`, D137).
- Barridos `valuation.value` y `attribution.resolve` registran cada pasada en `sweep_runs` (`shared`, una fila por job); consulta de pendientes por motivo. Retención por harness en la configuración del servidor.
- SPA `/health` (Gestión, solo manager) y su contador en el menú (`GET /me`); el checklist de Cierre de mes enlaza a Salud cuando exista (P3.3).
**Aceptación:** tests de `/admin/health`: sin rol de manager → 403; un dispositivo sin heartbeat en dos días laborables (D172), un trabajo fallido, un recolector en pausa (con sus días restantes) y una versión no probada aparecen; un barrido sin terminar bien en 20 min sale atrasado y suma al contador, y un uso de un modelo sin decidir sale pendiente con ese motivo sin sumar; una petición de relectura de opencode llega solo a los dispositivos con opencode y queda hecha cuando el heartbeat la confirma; e2e: un manager pide la relectura desde `/health` y ve «0 de N dispositivos»; sin rol de manager, Salud no está en el menú.
**Fuera de alcance:** alertas por email o Teams, gráficas históricas, reintentar trabajos desde la SPA.

## P2.5 · CLI de imputación: statusline y toast

**Objetivo:** que el contexto se vea en el harness (D33, D62).
**Lee:** `AGENTS.md`, `08-cli.md` (§ comandos timesheet/use/statusline/context, § configuración de harnesses), `05-attribution.md` (§ contexto para statusline), `09-api-spa.md` (§ API: Horas, Contexto, Contexto activo).
**Decide al empezar** (auditoría, `python3 tools/doc-audit/show.py <id>`): F018 (el servidor calcula el % de Claude Code con la ventana de models.dev; la statusline usa la ventana real) — riesgo a aceptar o mitigar; F161 (sin base jurídica, retención, supresión ni derecho de acceso para datos personales de empleados). Cada decisión se anota como nueva D en `decisions.md`.
**Entregables:**
- `GET /v1/me/context` (con el gasto del mes por suscripción para `forge status` y los días hasta la fecha objetivo de cierre, D100); caché de contexto en el daemon por repo y rama.
- `forge timesheet [date]` (abre `/timesheet` en el navegador; muestra en texto el resumen del día), `forge use` (tarea Redmine o issue, con la API de contexto activo de P2.4a1), `forge context --json`.
- `forge statusline` (encadenando statusline previa, con aviso de contexto alto desde el JSON de entrada, D91, y de recolectores en pausa, D104) + `harnesscfg/claudecode`; plugin opencode v2 (toast de contexto y de recolectores en pausa, lee `forge context --json`). `forge status` muestra los recolectores en pausa o con versión no probada (D104).
**Aceptación:** `forge statusline` < 50 ms sin red; muestra `◆ #4821 hoy 11,30 €`, `◇ sin tarea` o `◇ ayer sin confirmar` al final de la statusline del usuario; desde el día 25, `◇ 2 días sin confirmar, cierre en 3 días`; una statusline previa sigue apareciendo; con `forge use` activo muestra esa tarea; con `context_window.used_percentage` ≥ 70 % añade el aviso de contexto; con un recolector en pausa añade `◇ Forge no lee opencode 2.5`.
**Fuera de alcance:** TUI de «Horas» (backlog).
