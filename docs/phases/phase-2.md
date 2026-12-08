# F2 · Valoración e imputación

Resultado: cada consumo tiene unidades, coste y catálogo en €; el catálogo llega desde Redmine; cada uso se imputa a una tarea Redmine (solo por la rama, vía issue de GitHub y su campo «Redmine»; si no, asignada en «Horas», D85) y cada persona confirma su día en «Horas», que envía las horas a Redmine; Tu trabajo muestra sus issues y su gasto del mes; statusline y toast. **Al terminar: despliegue a los 7** (D27).

## P2.1 · SPA base y pricing

**Objetivo:** SPA con login y las fuentes de referencia fechadas (precios, FX, precio por crédito).
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ SPA, navegación, principios UX, § modelos, canales), `06-valuation.md` (§ suscripciones, datos de referencia, seed), `04-acl.md` (§ precios y tipos de cambio), `07-data-model.md` (§ pricing), `DESIGN.md`, `docs/design/visual-direction.md` y `docs/design/prototype/README.md` (pantalla de Catálogo).
**Entregables:**
- `web/`: Vite + React + TanStack Router/Query + shadcn/ui + Tailwind, tema de `DESIGN.md` en claro/oscuro, navegación de D95 con sus contadores (`GET /v1/me`), pantallas vacías con estado explicativo, login OIDC PKCE y Tu trabajo con el nombre de la persona. Servida como estáticos por la API.
- Módulo `pricing` (completa `subscriptions`, creada en P1.3a): `Model` (con `context_window` de models.dev, D91), `ModelAlias` (auto por coincidencia con models.dev; `pending` si ambigua; `no_catalog`, D58), `PriceVersion`, `FxRate`, `UnitPrice` (precio por crédito fechado de las suscripciones `credits`, D81).
- ACL `integrations/modelsdev` y `integrations/ecb` (traductores puros + fixtures). Job `pricing.snapshot` diario + carga inicial (precios con `valid_from` = consumo más antiguo; FX con `eurofxref-hist.xml` desde esa fecha y relleno de huecos con el de 90 días).
- API `/v1/model-aliases`, `/v1/channel-mappings`, `/v1/subscriptions` (+ `unit-prices`) + seed. SPA, en Catálogo: modelos sin identificar en «Por decidir»; pestaña Suscripciones con el precio por crédito y los canales (con los descartados de los heartbeats, D58).
**Aceptación:** login en `https://forge.devhi.com.es` muestra el nombre; `priceAt` devuelve la versión vigente en una fecha pasada; alias `claude-sonnet-5-5-20261015` → `anthropic/claude-sonnet-5.5`; `unitPriceAt` devuelve el precio vigente en una fecha pasada; tras la carga inicial no hay días sin FX desde el consumo más antiguo.
**Fuera de alcance:** valoración de eventos.

## P2.2 · Valoración por consumo

**Objetivo:** implementar las fórmulas de `06-valuation.md`.
**Lee:** `AGENTS.md`, `06-valuation.md` (completo), `03-domain.md` (§ invariantes), `07-data-model.md` (§ valuation).
**Entregables:**
- Módulo `valuation`: `valueEvent` (puro) según la unidad de la suscripción (créditos × precio por crédito, o USD medidos, D81), conversión EUR, flags `calculated/estimated`.
- Comprobar al empezar que models.dev publica precios > 0 para `github-copilot` (Copilot calculado por tokens, agente Claude vía proxy); si no, usar `catalog_provider` y anotarlo en `progress.md`.
- Job `valuation.value`. Vista `v_event_costs` (aún sin splits).
- Tu trabajo: hoja «Tu gasto en <mes>» (gasto diario, total, previsión lineal a fin de mes y coste por suscripción, D82), con `GET /v1/dashboards/home`.
**Aceptación:** tests de dominio: Copilot con `credits` reportados, Copilot calculado por tokens, cambio de precio por crédito a mitad de mes (cada uso con el de su fecha), fast mode (D57), Claude Ent con y sin coste reportado, LiteLLM con coste 0 → `fallback_price_provider`, el coste de un uso no cambia al llegar otros usos del mismo mes, FX de fin de semana.
**Fuera de alcance:** cierre (F3).

## P2.3a · Catálogo y Redmine (lectura)

**Objetivo:** catálogo prerrellenado desde Redmine (D68).
**Lee:** `AGENTS.md`, `03-domain.md` (§ catálogo, invariantes), `05-attribution.md` (§ destino único), `04-acl.md` (§ Redmine), `07-data-model.md` (§ identity, catalog), `09-api-spa.md` (§ catálogo; pantalla Catálogo), `docs/design/visual-direction.md` (§ Catálogo).
**Entregables:**
- Módulo `catalog`: `Client`, `Project`, `Repository`, `ChargeCode`, `WorkItem` (alta manual para tests); seed del cliente interno "Hiberus Industria 5.0" (D78; sus proyectos llegan de Redmine).
- `integrations/redmine` (lectura): `PUT /v1/me/credentials/redmine` (cifrada; valida con `/users/current.json` → `redmine_user_id`), `GET /v1/redmine/candidates`, job `catalog.syncRedmine` (proyectos, miembros, tareas abiertas y cerradas con sus horas estimadas (D90), horas de todo el proyecto, D52). Paso "clave Redmine" en `forge setup`.
- API `/v1/clients` (alta, renombrar, archivar/recuperar; D86).
- SPA `/catalog`: «Por decidir» con los proyectos Redmine sin cliente; pestañas Clientes (primera) y Proyectos (por cliente).
**Aceptación:** tests de ACL Redmine con fixtures (tarea que pasa a cerrada → `closed`; entrada de horas borrada → `deleted_at`); un proyecto Redmine nuevo aparece como candidato hasta que un manager le asigna cliente; no se puede archivar un cliente con proyectos ni el cliente interno; nombre de cliente duplicado → 409.
**Fuera de alcance:** motor de imputación, «Horas», GitHub.

## P2.3b · Motor de imputación

**Objetivo:** resolución determinista de cada consumo.
**Lee:** `AGENTS.md`, `03-domain.md` (§ invariantes), `05-attribution.md` (§ destino único, cadena, algoritmo, recálculo), `07-data-model.md` (§ attribution).
**Entregables:**
- Módulo `attribution`: `resolve(event)` puro según `05` (congelado, manual, contexto activo, work item por rama); una sola tarea por imputación, sin reglas ni repartos (D85); `assign` (a tarea o a work item), `confirmDay`/`reopenDay` (congelado D70); jobs `attribution.resolve` y `attribution.recompute` con ámbito mínimo; respeto de periodos cerrados y días confirmados.
**Aceptación:** tests de dominio: rama vinculada a una issue con tarea → esa tarea y su issue; issue sin tarea → sin resolver con `workItemId`, y se resuelve al darle tarea; sin rama ni asignación → sin resolver; una asignación manual gana al contexto activo y a la rama; asignar a una issue sin tarea no resuelve; un uso de un día confirmado no se mueve al cambiar la tarea de su issue y sí tras reabrir el día; una asignación de hoy no afecta a usos de otros días del mismo repo; el recálculo solo toca lo afectado.
**Fuera de alcance:** «Horas», GitHub.

## P2.3c · GitHub: issues, ramas y campo Redmine

**Objetivo:** cerrar la cadena rama → issue → tarea para que la imputación sea automática desde el despliegue (D37, D67, D75, D85).
**Lee:** `AGENTS.md`, `04-acl.md` (§ GitHub), `05-attribution.md` (§ cadena, algoritmo paso 3, resolución tardía), `07-data-model.md` (§ catalog), ADR-10.
**Entregables:**
- `integrations/github` (Octokit + GraphQL): auth de App, webhooks con HMAC (`issues`, `create`, `projects_v2_item`), traductores con fixtures y sincronización periódica de respaldo.
- Sync de `WorkItem` (con tipo, etiquetas, cierre, motivo y reaperturas, D90) y ramas vinculadas (`linkedBranches`, con fecha de creación de la rama).
- Lectura del campo numérico "Redmine" (D67) → validación contra el catálogo → `WorkItem.chargeCodeId` → `attribution.recompute` (los usos pendientes de esa issue se resuelven solos si su día no está confirmado); valor inválido → aviso en «Horas» de quien trabajó en la issue y en `/admin/health`.
**Aceptación:** tests de ACL con fixtures; una rama vinculada a una issue con campo "Redmine" válido resuelve sus usos a esa tarea y esa issue; cambiar el campo de una issue recalcula sus consumos no confirmados; rellenar el campo de una issue sin tarea resuelve sus usos pendientes; un id inexistente o de una tarea cerrada genera aviso y no imputa; un webhook repetido no duplica.
**Fuera de alcance:** PRs y coste por PR (P3.1), `forge branch` (backlog).

## P2.4a · «Horas» en el servidor y envío a Redmine

**Objetivo:** calcular el día de cada persona, confirmarlo y llevar sus horas a Redmine sin duplicados (D62, D70–D72).
**Lee:** `AGENTS.md`, `05-attribution.md` (§ revisión diaria: «Horas», § horas sugeridas), `07-data-model.md` (§ timesheets, `confirmed_days`), `09-api-spa.md` (§ API: Horas, contexto activo), `04-acl.md` (§ Redmine, reconciliación).
**Entregables:**
- Módulo `timesheets`: ventanas por persona-día (D72), una línea por tarea con desglose por issue (D71), grupos "sin tarea" del día (repo y rama, o carpeta), recientes y tareas asignadas para el selector, confirmar (registra en `attribution` con `confirmDay`) / reabrir, usos nuevos tras confirmar, aviso de jornada (jornada fija de D84 + horas ya imputadas en Redmine).
- Exportación a Redmine con el job `timesheets.export` (`TimeEntrySink`): una entrada por tarea-día sin actividad (la pone Redmine, D87), reconciliación por el marcador `[Forge]`, `PUT`/`DELETE` al reconfirmar.
- API `/v1/me/timesheets…` (líneas, "Sin tarea" agrupado, `assign`, `confirm`, `reopen`), `/v1/me/assign-targets` (tareas Redmine e issues de GitHub) y contexto activo.
**Aceptación:** tests de ventanas (uso aislado = 0,25 h; alternar entre dos tareas no suma más que el tiempo real); dos issues con la misma tarea → una entrada; dos issues con tareas distintas → dos entradas; no se puede confirmar con usos sin tarea; confirmar dos veces no duplica en Redmine; un fallo sin respuesta + reintento no duplica (reconciliación); reabrir y cambiar horas actualiza la entrada de Forge y no toca las entradas manuales.
**Fuera de alcance:** SPA.

## P2.4b · Horas, Tu trabajo y Ajustes en la SPA

**Objetivo:** que cada persona revise y confirme su día en un minuto.
**Lee:** `AGENTS.md`, `05-attribution.md` (§ revisión diaria: «Horas»), `09-api-spa.md` (§ navegación; pantallas Tu trabajo, Horas y Ajustes; principios UX), `10-cross-cutting.md` (§ privacidad), `DESIGN.md`, `docs/design/visual-direction.md` (§ Tu trabajo, Horas, Ajustes, el trazo de la issue).
**Entregables:**
- SPA `/timesheet` (pestañas de la semana, una línea por tarea con de dónde viene, "Sin tarea" con asignación por grupo y recientes, atajos, hoja del mes, aviso de usos nuevos tras confirmar).
- Tu trabajo (`/`): titular de la semana, «Confirmar <día>» si hay uno pendiente y hoja «Tus issues» con el trazo de sesiones de cada issue en curso y entregada y su coste (los hitos de la PR, lo normal de su tipo y las notas de la semana llegan en P3.4). Contador de días sin confirmar en Horas.
- `/settings`: pestañas Cuenta (clave Redmine), Equipos y **Privacidad** (D59, D79); contador de Ajustes en el menú.
**Aceptación:** e2e (Playwright): un uso con issue y tarea aparece ya en la línea de su tarea; dos usos en `main` del mismo repo forman un grupo "Sin tarea" → asignar el grupo a una tarea → confirmar → un recálculo no lo mueve; al día siguiente, un uso en ese mismo repo vuelve a aparecer "Sin tarea" (no se recuerda); la tarea recién usada sale primero en el selector; con un día sin confirmar, el contador de Horas y la acción principal de Tu trabajo llevan a ese día.
**Fuera de alcance:** Issues, ficha, notas de la semana, Proyectos y Equipo (F3).

## P2.5 · CLI de imputación: statusline y toast

**Objetivo:** que el contexto se vea en el harness (D33, D62).
**Lee:** `AGENTS.md`, `08-cli.md` (§ comandos timesheet/use/statusline/context, § configuración de harnesses), `05-attribution.md` (§ contexto para statusline).
**Entregables:**
- `GET /v1/me/context`; caché de contexto en el daemon por repo y rama.
- `forge timesheet [date]` (abre `/timesheet` en el navegador; muestra en texto el resumen del día), `forge use` (tarea Redmine o issue), `forge context --json`.
- `forge statusline` (encadenando statusline previa, con aviso de contexto alto desde el JSON de entrada, D91) + `harnesscfg/claudecode`; plugin opencode v2 (toast de contexto, lee `forge context --json`).
**Aceptación:** `forge statusline` < 50 ms sin red; muestra `◆ #4821 hoy 11,30 €`, `◇ sin tarea` o `◇ ayer sin confirmar` al final de la statusline del usuario; desde el día 25, `◇ 2 días sin confirmar, cierre en 3 días`; una statusline previa sigue apareciendo; con `forge use` activo muestra esa tarea; con `context_window.used_percentage` ≥ 70 % añade el aviso de contexto.
**Fuera de alcance:** TUI de «Horas» (backlog).
