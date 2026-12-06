# F2 · Valoración e imputación

Resultado: cada consumo tiene unidades de plan, coste y catálogo en €; el catálogo llega desde Redmine; cada uso se imputa solo (rama o carpeta) y cada persona confirma "Mi día", que envía las horas a Redmine; statusline y toast. **Al terminar: despliegue a los 7** (D27).

## P2.1 · SPA base, pricing y planes

**Objetivo:** SPA con login y las fuentes de referencia fechadas (precios, FX, planes).
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ SPA, principios UX), `06-valuation.md` (§ datos de referencia, seed), `04-acl.md` (§ precios y tipos de cambio), `07-data-model.md` (§ pricing).
**Entregables:**
- `web/`: Vite + React + TanStack Router/Query + shadcn/ui + Tailwind, claro/oscuro, layout con navegación (pantallas vacías con estado explicativo), login OIDC PKCE, Inicio con `GET /v1/me`. Servida como estáticos por la API.
- Módulo `pricing`: `Subscription` (con `fallback_price_provider`), `Model`, `ModelAlias` (auto por coincidencia con models.dev; `pending` si ambigua; `no_catalog`, D58), `PriceVersion`, `FxRate`, `PlanTemplate`, `PlanAssignment` (sin solapes).
- ACL `integrations/modelsdev` y `integrations/ecb` (traductores puros + fixtures). Job `pricing.snapshot` diario + carga inicial (precios con `valid_from` = día 1 del mes anterior; FX con el histórico de 90 días y relleno de huecos).
- API `/v1/model-aliases`, `/v1/plan-templates`, `/v1/plan-assignments` + seed. SPA `/settings/plans` y lista de alias pendientes.
**Aceptación:** login en `https://forge.devhi.com.es` muestra el nombre; `priceAt` devuelve la versión vigente en una fecha pasada; alias `claude-sonnet-5-5-20261015` → `anthropic/claude-sonnet-5.5`; asignaciones solapadas → error de dominio; tras la carga inicial no hay días sin FX en los últimos 90.
**Fuera de alcance:** valoración de eventos.

## P2.2 · Valoración por consumo y asientos

**Objetivo:** implementar las fórmulas de `06-valuation.md`.
**Lee:** `AGENTS.md`, `06-valuation.md` (completo), `03-domain.md` (§ invariantes), `07-data-model.md` (§ valuation).
**Entregables:**
- Módulo `valuation`: `valueEvent` (puro) por `BillingModel`, exceso por persona-suscripción-mes, asiento sin consumir (`SeatCharge`) con prorrateo por días e imputación al proyecto interno "Licencias", conversión EUR, flags `calculated/estimated`.
- Jobs `valuation.value`, `valuation.overage` (debounce) y `valuation.seats` (diario). Vista `v_event_costs` (aún sin splits).
- Inicio: tarjeta "Consumo de mis planes" (unidades vs incluido + previsión lineal a fin de mes).
**Aceptación:** tests de dominio: Copilot con `credits` reportados, Copilot calculado por tokens, exceso por persona independiente del orden de llegada (D53, D54), exceso no permitido, fast mode (D57), Claude Ent, LiteLLM con coste 0 → `fallback_price_provider`, asiento con alta a mitad de mes, FX de fin de semana.
**Fuera de alcance:** cierre (F3).

## P2.3 · Catálogo, Redmine (lectura) y motor de imputación

**Objetivo:** catálogo prerrellenado desde Redmine y resolución determinista de cada consumo (D68).
**Lee:** `AGENTS.md`, `03-domain.md` (§ catálogo, invariantes), `05-attribution.md` (§ carpeta de trabajo, cadena, algoritmo, reglas, recálculo), `04-acl.md` (§ Redmine), `07-data-model.md` (§ identity.credentials, catalog, attribution).
**Entregables:**
- Módulo `catalog`: `Client`, `Project` (con `folder_slug`, tarea por defecto), `Product` + `AllocationKey`, `Repository`, `ChargeCode`, `WorkItem` (alta manual para tests); seed de cliente interno y proyectos internos (D44).
- `integrations/redmine` (lectura): `PUT /v1/me/credentials/redmine` (cifrada), `GET /v1/redmine/candidates`, job `catalog.syncRedmine` (proyectos, tareas abiertas/cerradas, miembros, horas de todo el proyecto, D52). Paso "clave Redmine" en `forge setup`.
- Módulo `attribution`: `resolve(event)` puro según precedencia; reglas `path` (personal) y `repo` (personal o global); splits por producto; jobs `attribution.resolve` y `attribution.recompute` con ámbito mínimo; respeto de periodos cerrados.
- SPA `/catalog` (clientes y proyectos con nombre de carpeta, productos y claves, repos y reglas globales, promoción de reglas de repo personales a globales).
**Aceptación:** tests de dominio: `@forge/projects/vw/picking/x` → VW › Picking; `@forge/projects/osiris/…` → reparto del producto; carpeta desconocida → sin proyecto; work item con tarea gana a regla de repo; regla de repo personal no afecta a otras personas; cambio de regla recalcula solo lo afectado. Test de ACL Redmine con fixtures.
**Fuera de alcance:** "Mi día", GitHub.

## P2.4 · "Mi día" (servidor + SPA) con envío a Redmine

**Objetivo:** que cada persona revise y confirme su día en un minuto, y sus horas lleguen a Redmine (D62).
**Lee:** `AGENTS.md`, `05-attribution.md` (§ "Mi día", § horas), `07-data-model.md` (§ timesheets), `09-api-spa.md` (§ Mi día, principios UX), `04-acl.md` (§ Redmine).
**Entregables:**
- Módulo `timesheets`: ventanas de actividad (hueco > 30 min corta, redondeo 0,25 h, por persona-día-proyecto), `daily_timesheets`/`timesheet_lines`, tarea sugerida (issue, última confirmada en ese proyecto, tareas asignadas en Redmine, tarea por defecto del proyecto), confirmar/reabrir, aviso de jornada (`persons.daily_hours` + horas ya imputadas en Redmine).
- Exportación idempotente a Redmine al confirmar (`TimeEntrySink`, actividad por defecto del proyecto).
- API `/v1/me/timesheets…` (líneas, "Sin proyecto" agrupado por carpeta/sesión, `assign` con `always`, `confirm`, `reopen`), contexto activo.
- SPA `/timesheet` (atajos, tira semanal), Inicio: "Mi gasto por proyecto" (toggle Coste / Catálogo) y "Pendientes"; `/settings` (mis carpetas asignadas, dispositivos, opt-in títulos, **Privacidad** D59).
**Aceptación:** tests del algoritmo de ventanas; confirmar dos veces no duplica entradas en Redmine; e2e (Playwright): usos en `@forge/projects/vw/picking` aparecen ya en su línea; uso en Escritorio aparece en "Sin proyecto" → asignar → confirmar → un recálculo no lo mueve; carpeta nueva bajo `projects` → se pregunta una vez.
**Fuera de alcance:** dashboards de decisión.

## P2.5 · CLI de imputación: carpetas, statusline y toast

**Objetivo:** que el contexto se vea en el harness y las carpetas de proyecto existan en cada equipo (D33, D62).
**Lee:** `AGENTS.md`, `08-cli.md` (§ comandos timesheet/folders/assign/use/statusline/context, § centro Forge, § configuración de harnesses), `05-attribution.md` (§ carpeta de trabajo, § contexto para statusline).
**Entregables:**
- `GET /v1/me/context`, `GET /v1/me/project-folders`; caché de contexto en el daemon.
- `forge folders` (crea `~/forge/projects/<client>/<project>/` de mis proyectos; en WSL enlaza a la carpeta de Windows si existe), paso de carpetas en `forge setup`.
- `forge timesheet [date]` (abre `/timesheet` en el navegador; muestra en texto el resumen del día), `forge assign`, `forge use`, `forge context --json`.
- `forge statusline` (encadenando statusline previa) + `harnesscfg/claudecode`; plugin opencode v2 (toast de contexto, lee `forge context --json`).
**Aceptación:** `forge statusline` < 50 ms sin red; muestra `◆ Cliente › Proyecto › #tarea · hoy X €`, `◇ sin proyecto · forge timesheet` o `◇ ayer sin confirmar · forge timesheet`; una statusline previa sigue apareciendo; `forge folders` es idempotente.
**Fuera de alcance:** TUI de "Mi día" (backlog).
