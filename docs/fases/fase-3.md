# F3 · Imputación

Resultado: catálogo propio con carpetas de trabajo, imputación automática, "Mi día" en SPA y terminal (D62), statusline y toast. **Tras esta fase se despliega a los 7** (D27).

## P3.1 · Catálogo y motor de atribución — M

**Objetivo:** catálogo y resolución determinista de cada consumo.
**Lee:** `AGENTS.md`, `03-dominio.md` (§ catálogo, invariantes 2-6), `05-atribucion.md` (§ cadena, algoritmo, reglas, recálculo), `07-datos.md` (§ catalog, attribution).
**Entregables:**
- Módulo `catalog`: `Client`, `Project`, `Product` (con `folder_slug`, D62) + `AllocationKey` (Σ = 100 %, vigencias sin solape), `Repository`, `ChargeCode`, `WorkItem` (sin integración aún: alta manual para tests), seed de cliente interno y proyectos internos (D44).
- Módulo `attribution`: `resolve(event)` puro según precedencia (contexto activo > work item > carpeta de trabajo `@forge/…` > regla de carpeta > regla de repo > asignación manual); reglas `path` (personal) y `repo` (global); splits por producto; jobs `attribution.resolve` y `attribution.recompute` con ámbito mínimo; respeto de periodos cerrados.
- API catálogo y reglas.
**Aceptación:** tests de dominio cubriendo: `@forge/vw/picking/x` → VW › Picking, `@forge/osiris/…` → reparto del producto, carpeta desconocida bajo `@forge` → sin proyecto, asignación manual respetada en recálculo, prefijo más largo, repo+subruta, producto con clave vigente por fecha, work item con partida gana a regla de repo, work item sin partida → proyecto por regla + aviso, cambio de regla recalcula solo lo afectado.
**Fuera de alcance:** sincronización Redmine/GitHub (F4), UI de "Mi día".

## P3.2 · "Mi día" (SPA) y catálogo en SPA — M

**Objetivo:** que cada persona revise y confirme su día en un minuto (D62).
**Lee:** `AGENTS.md`, `05-atribucion.md` (§ carpeta de trabajo, "Mi día", horas), `07-datos.md` (§ timesheets), `09-api-spa.md` (§ Mi día, catálogo, principios UX).
**Entregables:**
- Módulo `timesheets` (parte local): ventanas de actividad (hueco > 30 min corta, redondeo 0,25 h, por persona-día-proyecto), `daily_timesheets`/`timesheet_lines`, tarea sugerida (issue o última confirmada en ese proyecto), confirmar/reabrir.
- API `/v1/me/timesheets…` (líneas, sin proyecto agrupado por carpeta/sesión, `assign` con `always`, `confirm`, `reopen`), `GET /me/project-folders`, contexto activo.
- SPA `/timesheet` (atajos, tira semanal), `/catalog` (clientes/proyectos con nombre de carpeta, productos y claves, repos, reglas de repo), `/settings` (mis carpetas asignadas, dispositivos, opt-in títulos, **Privacidad** D59).
- Inicio: "Mi gasto por proyecto" (toggle Coste / Catálogo) y "Pendientes" (días sin confirmar).
**Aceptación:** tests del algoritmo de ventanas; test e2e (Playwright): usos en `@forge/vw/picking` aparecen ya en su línea; uso en Escritorio aparece en "Sin proyecto" → asignar → confirmar día → el día queda confirmado y un recálculo no lo mueve; carpeta nueva bajo `@forge` → se pregunta una vez y los siguientes usos se imputan solos.
**Fuera de alcance:** envío de horas a Redmine (F4), dashboards de decisión.

## P3.3 · TUI "Mi día", carpetas, statusline y toast — M

**Objetivo:** imputar sin salir del terminal y ver el contexto en el harness (D33, D62).
**Lee:** `AGENTS.md`, `08-cli.md` (§ comandos dia/carpetas/assign/use/statusline/context, configuración de harnesses, estilo visual), `05-atribucion.md` (§ contexto para statusline).
**Entregables:**
- `GET /v1/me/context`; caché de contexto en el daemon.
- `forge timesheet` (Bubble Tea, misma semántica que la SPA), `forge folders`, `forge assign`, `forge use`, `forge context --json`.
- `forge statusline` (encadenando statusline previa) + `harnesscfg/claudecode`.
- Plugin opencode v2 (`Plugin.define`) que muestra toast de contexto al iniciar sesión (lee `forge context --json`).
- `teatest` de los flujos principales.
**Aceptación:** `forge statusline` < 50 ms sin red; muestra `◆ Cliente › Proyecto › #tarea · hoy X €` o `◇ sin proyecto · forge timesheet` / `◇ ayer sin confirmar · forge timesheet`; una statusline previa del usuario sigue apareciendo.
**Fuera de alcance:** `forge branch` (F4).
