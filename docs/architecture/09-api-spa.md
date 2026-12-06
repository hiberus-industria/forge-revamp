# 09 · API y SPA

## API REST

Fuente de verdad: `contracts/openapi.yaml`. Prefijo `/v1`. JSON, errores RFC 9457 (`application/problem+json`). Autenticación Bearer JWT de Keycloak. Paginación por cursor.

| Grupo | Endpoints | Quién |
|---|---|---|
| Ingesta | `POST /ingest/events` (lote ≤ 500, gzip; respuesta `{accepted, duplicated, superseded, rejected[]}`; el `deviceId` debe ser de la persona del token, si no 403), `GET /ingest/channels` (canales que paga Hiberus, D58) | dispositivo |
| Dispositivos | `POST /devices` (registro), `POST /devices/heartbeat`, `GET /me/devices`, `DELETE /me/devices/{id}` | persona |
| Contexto | `GET /me/context?repo&branch&path` (destino + gasto de hoy + días sin confirmar) | dispositivo |
| Yo | `GET /me`, `PATCH /me` (login de GitHub), `PUT /me/credentials/redmine`, `GET /me/project-folders` (carpetas de trabajo de mis proyectos, D62) | persona |
| Mi día | `GET /me/timesheets?from&to` (estado por día), `GET /me/timesheets/{date}` (líneas por proyecto + sin proyecto), `PATCH /me/timesheets/{date}/lines/{lineId}` `{chargeCodeId, minutes}` (líneas por proyecto-tarea, D71), `POST /me/timesheets/{date}/assign` `{usageEventIds \| groupKey, projectId \| productId, always?: bool}` (always → regla personal o de repo), `POST /me/timesheets/{date}/confirm` (fija, congela la imputación y exporta horas, D70), `POST /me/timesheets/{date}/reopen` (descongela; al reconfirmar corrige o borra en Redmine solo las entradas de Forge) | persona |
| Contexto activo | `POST /me/active-context`, `DELETE /me/active-context` | persona |
| Catálogo | `GET/POST/PATCH /clients`, `/projects`, `/products` (+ `/allocation-keys`), `GET /charge-codes?projectId`, `GET /work-items?q`, `GET/POST/PATCH /repositories`, `GET /redmine/candidates`, `GET /redmine/activities` | lectura: todos · escritura: manager |
| Reglas | `GET/DELETE /rules` (personales: dueño; globales: manager), `POST /me/rules` (regla de carpeta personal, `forge assign`), `POST /rules` (regla de repo global, manager), `POST /rules/{id}/promote` (personal → global, manager, D68); el resto se crean solas desde "Mi día" | persona/manager |
| Modelos | `GET /model-aliases?status=pending`, `PATCH /model-aliases/{id}` | manager |
| Canales | `GET/POST/PATCH/DELETE /channel-mappings` (herramienta + proveedor → suscripción, D58; incluye los descartados que llegan en los heartbeats) | manager |
| Personas | `GET /persons`, `PATCH /persons/{id}` (rol funcional, jornada `daily_hours`, login de GitHub) | manager |
| Planes | `GET/POST/PATCH /plan-templates`, `/plan-assignments` | manager |
| Periodos | `GET /periods`, `GET /periods/{p}/checklist`, `POST /periods/{p}/close`, `POST /periods/{p}/reopen {reason}` | manager |
| Dashboards | `GET /dashboards/home`, `/dashboards/projects`, `/dashboards/plans` (`/dashboards/models`: backlog, D69) (filtros: periodo, cliente, proyecto, persona*, herramienta) | *persona solo manager |
| Informes | `GET /reports/clients/{id}?period=…&format=json|xlsx` (PDF: vista imprimible, D69) | manager |
| Coste PR | `GET /change-requests/cost?repo=…&number=…` (el repo canónico lleva `/`) | todos |
| Webhooks | `POST /webhooks/github` (firma HMAC) | GitHub |
| Distribución | `GET /install.sh`, `GET /install.ps1`, `GET /downloads/*`, `GET /cli/versions` | público |
| Salud | `GET /healthz`, `GET /admin/health` (recolectores con errores, jobs fallidos, alias pendientes) | público / manager |

**Autorización** (D10, D63): solo roles de Keycloak (`forge-user`, `forge-manager`); middleware que aplica a cada consulta el ámbito de la persona: detalle propio siempre; agregados por cliente/proyecto para todos; detalle por persona solo `forge-manager`. Implementado en `application` (no en SQL ad hoc en controladores).

## SPA

React + Vite, TanStack Router (rutas tipadas) + TanStack Query (cliente generado de OpenAPI), shadcn/ui + Tailwind, ECharts. Login OIDC PKCE (`oidc-client-ts`). UI en español, `Intl` es-ES, modo claro/oscuro. Rendimiento: rutas con *lazy loading*; dashboards leen vistas materializadas.

### Pantallas

| Ruta | Pantalla | Perfil | Contenido clave |
|---|---|---|---|
| `/` | **Inicio** (D36) | todos | Consumo de mis planes (barras vs incluido + previsión fin de mes) · Mi gasto por proyecto (toggle Coste / Catálogo) · Pendientes (días sin confirmar, días para cierre) · Proyectos (solo managers: todos, D63) |
| `/onboarding` | **Primeros pasos** | todos | Primer acceso sin equipos: qué recoge Forge, instalar (comando por SO, avanza solo con el primer heartbeat), clave Redmine (posponible), carpetas de trabajo, recuperación del mes. Sin navegación de la app; "Terminar más tarde" → Inicio con recordatorio. Ver `docs/design/visual-direction.md` |
| `/timesheet` | **Mi día** (D62) | todos | Líneas por proyecto y tarea (horas sugeridas, coste, tarea sugerida en la línea "sin tarea"), "Sin proyecto" con asignación por grupo, aviso de jornada, "Confirmar día y enviar horas"; tira de la semana para saltar a días pendientes; atajos de teclado; aviso de usos nuevos tras confirmar |
| `/projects` | **Rentabilidad** (D20) | todos (agregado) | Por cliente/proyecto/partida: coste, catálogo, horas Redmine, €/h IA, top PRs, tendencia |
| `/models` | **Eficiencia** (backlog, D69) | todos | Mix de modelos/herramientas, coste por PR, tasa de caché, coste por 1k tokens de salida |
| `/plan-sizing` | **Dimensionar planes** (D51) | manager | Uso vs incluido por persona-plan (3 meses), asientos sin uso, sugerencias explicadas |
| `/period-close` | **Cierre de mes** (D50) | manager | Checklist por persona, alias pendientes, botón cerrar/reabrir, historial |
| `/reports` | **Informe cliente** (D49) | manager | Vista previa imprimible (PDF desde el navegador) + Excel |
| `/catalog` | **Catálogo** | manager (escritura) | Clientes y proyectos con su **nombre de carpeta** (prerrelleno Redmine), productos y claves de reparto, repos, reglas globales, alias de modelos, **canales** (D58) |
| `/settings` | **Ajustes** | todos | Clave Redmine, login de GitHub, dispositivos (estado, último envío, errores), mis carpetas asignadas (reglas personales, se pueden borrar), **Privacidad** (D59: qué se recoge y para qué, qué no, quién ve qué, ejemplo de evento; en un equipo pequeño un rol o un proyecto puede delatar a la persona, D79) |
| `/settings/plans` | **Planes** (D26, D74) | manager | Plantillas y asignaciones por persona por meses completos |
| `/settings/people` | **Personas** | manager | Rol funcional, jornada, login de GitHub y dispositivos de cada persona |

### Principios de UX

- **Cero estados vacíos mudos**: cada vacío explica el siguiente paso (p. ej. "Instala Forge: `curl …`").
- **Una acción principal por pantalla**, atajos de teclado en "Mi día".
- **Cifras siempre con su naturaleza**: badge "provisional" (mes abierto), "estimado" (Kiro/sin tokens), "calculado" (sin coste reportado).
- **Banner de cierre** desde el día 25 con nº de pendientes.
- Accesibilidad AA, colores de gráficos validados en claro/oscuro.
