# F2 · Valoración e imputación

Resultado: cada consumo tiene unidades de plan, coste y catálogo en €; el catálogo llega desde Redmine; cada uso se imputa solo (rama o carpeta) y cada persona confirma "Mi día", que envía las horas a Redmine; statusline y toast. **Al terminar: despliegue a los 7** (D27).

## P2.1 · SPA base, pricing y planes

**Objetivo:** SPA con login y las fuentes de referencia fechadas (precios, FX, planes).
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ SPA, principios UX, § modelos, canales, planes), `06-valuation.md` (§ tipos de plan, datos de referencia, seed), `04-acl.md` (§ precios y tipos de cambio), `07-data-model.md` (§ pricing), `docs/design/visual-direction.md`, `docs/design/tokens.md` y `docs/design/prototype/README.md` (pantallas de Planes y Catálogo).
**Entregables:**
- `web/`: Vite + React + TanStack Router/Query + shadcn/ui + Tailwind, claro/oscuro, layout con navegación (pantallas vacías con estado explicativo), login OIDC PKCE, Inicio con `GET /v1/me`. Servida como estáticos por la API.
- Módulo `pricing` (completa `subscriptions`, creada en P1.3a): `Model`, `ModelAlias` (auto por coincidencia con models.dev; `pending` si ambigua; `no_catalog`, D58), `PriceVersion`, `FxRate`, `PlanTemplate` (sin `overage_allowed`, D77), `PlanAssignment` (meses completos, sin solapes, D74).
- ACL `integrations/modelsdev` y `integrations/ecb` (traductores puros + fixtures). Job `pricing.snapshot` diario + carga inicial (precios con `valid_from` = consumo más antiguo; FX con `eurofxref-hist.xml` desde esa fecha y relleno de huecos con el de 90 días).
- API `/v1/model-aliases`, `/v1/channel-mappings`, `/v1/plan-templates`, `/v1/plan-assignments` + seed. SPA `/settings/plans`, alias pendientes y canales (con los descartados de los heartbeats, D58).
**Aceptación:** login en `https://forge.devhi.com.es` muestra el nombre; `priceAt` devuelve la versión vigente en una fecha pasada; alias `claude-sonnet-5-5-20261015` → `anthropic/claude-sonnet-5.5`; asignaciones solapadas o que no empiezan en día 1 → error de dominio; tras la carga inicial no hay días sin FX desde el consumo más antiguo.
**Fuera de alcance:** valoración de eventos.

## P2.2 · Valoración por consumo y asientos

**Objetivo:** implementar las fórmulas de `06-valuation.md`.
**Lee:** `AGENTS.md`, `06-valuation.md` (completo), `03-domain.md` (§ invariantes), `07-data-model.md` (§ valuation).
**Entregables:**
- Módulo `valuation`: `valueEvent` (puro) por `BillingModel`, exceso por persona-suscripción-mes, asiento sin consumir (`SeatCharge`) por mes completo (D74) e imputación al proyecto interno "Licencias", conversión EUR, flags `calculated/estimated`.
- Comprobar al empezar que models.dev publica precios > 0 para `github-copilot` (Copilot calculado por tokens, agente Claude vía proxy); si no, usar `catalog_provider` y anotarlo en `progress.md`.
- Jobs `valuation.value`, `valuation.overage` (debounce) y `valuation.seats` (diario). Vista `v_event_costs` (aún sin splits).
- Inicio: tarjeta "Consumo de mis planes" (unidades vs incluido + previsión lineal a fin de mes).
**Aceptación:** tests de dominio: Copilot con `credits` reportados, Copilot calculado por tokens, exceso por persona independiente del orden de llegada (D53, D54), fast mode (D57), Claude Ent con asiento 0 y con asiento > 0, LiteLLM con coste 0 → `fallback_price_provider`, alta a mitad de mes cuenta el mes entero (D74), cuadre en USD (Σ coste + Σ asiento sin consumir = Σ pagado), FX de fin de semana.
**Fuera de alcance:** cierre (F3).

## P2.3a · Catálogo y Redmine (lectura)

**Objetivo:** catálogo prerrellenado desde Redmine y gestión de personas (D68).
**Lee:** `AGENTS.md`, `03-domain.md` (§ catálogo, invariantes), `05-attribution.md` (§ carpeta de trabajo), `04-acl.md` (§ Redmine), `07-data-model.md` (§ identity, catalog), `09-api-spa.md` (§ catálogo, personas; pantallas Catálogo y Personas).
**Entregables:**
- Módulo `catalog`: `Client`, `Project` (con `folder_slug`, tarea por defecto, `assignable`), `Product` + `AllocationKey`, `Repository` (con ramas de larga vida, D75), `ChargeCode`, `WorkItem` (alta manual para tests); seed del cliente interno y sus proyectos (D78, "Licencias" no asignable); unicidad de `folder_slug` entre clientes y productos, sin distinguir mayúsculas.
- `integrations/redmine` (lectura): `PUT /v1/me/credentials/redmine` (cifrada; valida con `/users/current.json` → `redmine_user_id`), `GET /v1/redmine/candidates` y `/activities`, job `catalog.syncRedmine` (proyectos, miembros, tareas abiertas y cerradas, horas de todo el proyecto, D52). Paso "clave Redmine" en `forge setup`.
- Personas: `GET/PATCH /v1/persons` (rol funcional, jornada) y SPA `/settings/people`.
- SPA `/catalog` (clientes y proyectos con nombre de carpeta, productos y claves de reparto, repos).
**Aceptación:** tests de ACL Redmine con fixtures (tarea que pasa a cerrada → `closed`; entrada de horas borrada → `deleted_at`); nombre de carpeta de producto igual al de un cliente → error; "Licencias" no aparece como asignable.
**Fuera de alcance:** motor de imputación, "Mi día", GitHub.

## P2.3b · Motor de imputación

**Objetivo:** resolución determinista de cada consumo.
**Lee:** `AGENTS.md`, `03-domain.md` (§ invariantes), `05-attribution.md` (§ cadena, algoritmo, reglas, recálculo), `07-data-model.md` (§ attribution).
**Entregables:**
- Módulo `attribution`: `resolve(event)` puro según `05` (congelado, manual, contexto activo, work item, carpeta, regla de carpeta, regla de repo); reglas `path` (personal) y `repo` (personal o global, con promoción); splits por producto; `confirmDay`/`reopenDay` (congelado D70, tareas de la línea "sin tarea" D71); jobs `attribution.resolve` y `attribution.recompute` con ámbito mínimo; respeto de periodos cerrados y días confirmados.
- API `/v1/rules`, `/v1/me/rules`, `/v1/rules/{id}/promote`; SPA `/catalog`: reglas globales y promoción.
**Aceptación:** tests de dominio: `@forge/projects/vw/picking/x` y `@forge/projects/VW/Picking` → VW › Picking; `@forge/projects/osiris/…` → reparto del producto; carpeta desconocida → sin proyecto; work item con tarea gana a regla de repo; una asignación manual gana a una regla creada después; un uso de un día confirmado no se mueve con una regla nueva y sí tras reabrir el día; regla de repo personal no afecta a otras personas; cambio de regla recalcula solo lo afectado.
**Fuera de alcance:** "Mi día", GitHub.

## P2.4a · "Mi día" en el servidor y envío a Redmine

**Objetivo:** calcular el día de cada persona, confirmarlo y llevar sus horas a Redmine sin duplicados (D62, D70–D72).
**Lee:** `AGENTS.md`, `05-attribution.md` (§ "Mi día", § horas), `07-data-model.md` (§ timesheets, `confirmed_days`), `09-api-spa.md` (§ Mi día, contexto activo), `04-acl.md` (§ Redmine, reconciliación).
**Entregables:**
- Módulo `timesheets`: ventanas por persona-día (D72), líneas por proyecto-tarea (D71), tarea sugerida, confirmar (registra en `attribution` con `confirmDay`) / reabrir, usos nuevos tras confirmar, aviso de jornada (`persons.daily_hours` + horas ya imputadas en Redmine).
- Exportación a Redmine con el job `timesheets.export` (`TimeEntrySink`): una entrada por proyecto-tarea-día, actividad por defecto del proyecto, reconciliación por el marcador `[Forge]`, `PUT`/`DELETE` al reconfirmar.
- API `/v1/me/timesheets…` (líneas, "Sin proyecto" agrupado por carpeta/sesión, `assign` con `always`, `confirm`, `reopen`) y contexto activo.
**Aceptación:** tests de ventanas (uso aislado = 0,25 h; alternar entre dos proyectos no suma más que el tiempo real; un uso de producto reparte horas por su clave); dos issues del mismo proyecto con tareas distintas → dos entradas; confirmar dos veces no duplica en Redmine; un fallo sin respuesta + reintento no duplica (reconciliación); reabrir y cambiar horas actualiza la entrada de Forge y no toca las entradas manuales.
**Fuera de alcance:** SPA.

## P2.4b · "Mi día" en la SPA, Inicio y Ajustes

**Objetivo:** que cada persona revise y confirme su día en un minuto.
**Lee:** `AGENTS.md`, `05-attribution.md` (§ "Mi día"), `09-api-spa.md` (§ pantallas Inicio, Mi día y Ajustes, principios UX), `10-cross-cutting.md` (§ privacidad).
**Entregables:**
- SPA `/timesheet` (líneas por proyecto-tarea, "Sin proyecto" con asignación por grupo, atajos, tira semanal, aviso de usos nuevos tras confirmar).
- Inicio: "Mi gasto por proyecto" (toggle Coste / Catálogo) y "Pendientes".
- `/settings` (clave Redmine, dispositivos, mis carpetas asignadas, **Privacidad** D59/D79).
**Aceptación:** e2e (Playwright): usos en `@forge/projects/vw/picking` aparecen ya en su línea; uso en Escritorio aparece en "Sin proyecto" → asignar → confirmar → un recálculo no lo mueve; carpeta nueva bajo `projects` → se pregunta una vez.
**Fuera de alcance:** dashboards de decisión.

## P2.5 · CLI de imputación: carpetas, statusline y toast

**Objetivo:** que el contexto se vea en el harness y las carpetas de proyecto existan en cada equipo (D33, D62).
**Lee:** `AGENTS.md`, `08-cli.md` (§ comandos timesheet/folders/assign/use/statusline/context, § centro Forge, § configuración de harnesses), `05-attribution.md` (§ carpeta de trabajo, § contexto para statusline).
**Entregables:**
- `GET /v1/me/context`, `GET /v1/me/project-folders`; caché de contexto en el daemon.
- `forge folders` (crea `~/forge/projects/<client>/<project>/` de mis proyectos; en WSL enlaza a la carpeta de Windows si existe), paso de carpetas en `forge setup`.
- `forge timesheet [date]` (abre `/timesheet` en el navegador; muestra en texto el resumen del día), `forge assign` (`POST /v1/me/rules`), `forge use`, `forge context --json`.
- `forge statusline` (encadenando statusline previa) + `harnesscfg/claudecode`; plugin opencode v2 (toast de contexto, lee `forge context --json`).
**Aceptación:** `forge statusline` < 50 ms sin red; muestra `◆ Cliente › Proyecto › #tarea · hoy X €`, `◇ sin proyecto · forge timesheet` o `◇ ayer sin confirmar · forge timesheet`; una statusline previa sigue apareciendo; `forge folders` es idempotente.
**Fuera de alcance:** TUI de "Mi día" (backlog).
