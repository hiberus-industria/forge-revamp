# 09 · API y SPA

## API REST

Fuente de verdad: `contracts/openapi.yaml`. Prefijo `/v1`. JSON, errores RFC 9457 (`application/problem+json`). Autenticación Bearer JWT de Keycloak. Paginación por cursor.

| Grupo | Endpoints | Quién |
|---|---|---|
| Ingesta | `POST /ingest/events` (lote ≤ 500, gzip; respuesta `{accepted, duplicated, superseded, rejected[]}`; el `deviceId` debe ser de la persona del token, si no 403), `GET /ingest/channels` (canales que paga Hiberus, D58) | dispositivo |
| Dispositivos | `POST /devices` (registro), `POST /devices/heartbeat`, `GET /me/devices`, `DELETE /me/devices/{id}` | persona |
| Contexto | `GET /me/context?repo&branch` (tarea resuelta + gasto de hoy + días sin confirmar) | dispositivo |
| Yo | `GET /me`, `PUT /me/credentials/redmine` | persona |
| Mi día | `GET /me/timesheets?from&to` (estado por día), `GET /me/timesheets/{date}` (líneas por tarea con desglose por issue + grupos "sin tarea" del día), `PATCH /me/timesheets/{date}/lines/{lineId}` `{minutes}` (D71), `GET /me/assign-targets?q` (tareas Redmine de mis proyectos e issues GitHub; vacío → recientes y mis tareas asignadas), `POST /me/timesheets/{date}/assign` `{usageEventIds \| groupKey, chargeCodeId \| workItemId}` (sin reglas: no se recuerda para otros días, D85), `POST /me/timesheets/{date}/confirm` (fija, congela la imputación y exporta horas, D70), `POST /me/timesheets/{date}/reopen` (descongela; al reconfirmar corrige o borra en Redmine solo las entradas de Forge) | persona |
| Contexto activo | `POST /me/active-context` `{chargeCodeId \| workItemId, until?}`, `DELETE /me/active-context` | persona |
| Catálogo | `GET/POST/PATCH /clients` (alta, nombre, archivar/recuperar, D86), `/projects`, `GET /charge-codes?projectId&q`, `GET /work-items?q`, `GET /redmine/candidates` | lectura: todos · escritura: manager |
| Modelos | `GET /model-aliases?status=pending`, `PATCH /model-aliases/{id}` | manager |
| Canales | `GET/POST/PATCH/DELETE /channel-mappings` (herramienta + proveedor → suscripción, D58; incluye los descartados que llegan en los heartbeats), `GET /subscriptions`, `POST /subscriptions/{id}/unit-prices` (precio por crédito desde una fecha, D81) | manager |
| Periodos | `GET /periods`, `GET /periods/{p}/checklist`, `POST /periods/{p}/close`, `POST /periods/{p}/reopen {reason}` | manager |
| Dashboards | `GET /dashboards/home`, `/dashboards/projects`, `/dashboards/efficiency` (D91) (filtros: periodo, cliente, proyecto, tipo de issue, persona*, herramienta) | *persona y comparación entre personas solo manager (D92) |
| Unidad de trabajo | `GET /work-items/{id}/unit` (ficha: cronología, coste, forma de trabajar, resultado y mediana del tipo; nombres solo para managers), `GET /me/weekly?week=` (Mi semana), `GET /persons/{id}/weekly?week=` | persona / manager (D92) |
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
| `/` | **Inicio** (D36) | todos | Mi gasto del mes (coste por suscripción en una escala común + previsión fin de mes, D82) · Mi gasto por proyecto (toggle Coste / Catálogo) · **Mi semana** (D91) · Pendientes (días sin confirmar, días para cierre) · Proyectos (solo managers: todos, D63) |
| `/onboarding` | **Primeros pasos** | todos | Primer acceso sin equipos: qué recoge Forge, instalar (comando por SO, avanza solo con el primer heartbeat), clave Redmine (posponible), recuperación del mes. Sin navegación de la app; "Terminar más tarde" → Inicio con recordatorio. Ver `docs/design/visual-direction.md` |
| `/timesheet` | **Mi día** (D62) | todos | Una línea por tarea Redmine (horas sugeridas, coste, desglose por issue), "Sin tarea" agrupado dentro del día con asignación a tarea o issue (recientes primero), aviso de jornada (D84), "Confirmar día y enviar horas"; tira de la semana para saltar a días pendientes; atajos de teclado; aviso de usos nuevos tras confirmar |
| `/projects` | **Rentabilidad** (D20) | todos (agregado) | Por cliente/proyecto/partida: coste, catálogo, horas Redmine, €/h IA, top PRs, tendencia |
| `/work-items/:id` | **Ficha de la issue** (D91) | todos | Cronología (sesiones, PR, revisiones, CI, merge), coste, forma de trabajar (turnos, contexto, compactaciones, subagentes, modelo y esfuerzo), resultado, horas (Forge, Redmine, estimadas) y la mediana de su tipo. Se abre desde "Mi día", Rentabilidad, Eficiencia y el comentario de la PR |
| `/efficiency` | **Eficiencia** (D91) | todos (agregado); manager con persona | Cinco vistas, siempre por tipo de issue y con medianas (ver abajo). Manager: filtro por persona y tabla de comparación entre personas (D92) |
| `/period-close` | **Cierre de mes** (D50) | manager | Checklist por persona, alias pendientes, botón cerrar/reabrir, historial |
| `/reports` | **Informe cliente** (D49) | manager | Vista previa imprimible (PDF desde el navegador) + Excel |
| `/catalog` | **Catálogo** | manager (escritura) | **Clientes** (primera pestaña: alta, renombrar, archivar; D86), proyectos Redmine con su cliente (prerrelleno Redmine; el cliente se elige entre los de Forge), alias de modelos, **canales** (D58) y precio por crédito de cada suscripción (D81) |
| `/settings` | **Ajustes** | todos | Clave Redmine, dispositivos (estado, último envío, errores), **Privacidad** (D59: qué se recoge y para qué, qué no, quién ve qué, ejemplo de evento; en un equipo pequeño un proyecto o una herramienta puede delatar a la persona, D79) |

### Eficiencia (D91)

Cinco vistas, todas por tipo de issue (D93) y con medianas; un tipo con menos de 10 issues entregadas en el periodo muestra "sin referencia" (invariante 11):

1. **Coste y ciclo por issue entregada**: mediana de coste y de días (rama creada → merge), con tendencia mensual.
2. **Resultado de los cambios**: rondas de revisión, % de PRs con CI en rojo antes del merge, % cerradas sin merge, % de issues reabiertas.
3. **Salud de las sesiones**: contexto máximo sobre la ventana del modelo, compactaciones por issue, turnos de la persona por issue, % de coste en subagentes, tasa de caché.
4. **Modelo y esfuerzo**: reparto del coste por modelo y nivel de esfuerzo en cada tipo de issue.
5. **Herramientas IA**: coste y resultado por harness.

### Mi semana (D91)

Dos o tres observaciones por semana, de **cinco reglas fijas** sobre los usos de la persona (sin IA; umbrales en la configuración de `reporting`, revisables tras el primer mes):

| Regla | Se cumple si… |
|---|---|
| Contexto alto | Alguna sesión pasa del 70 % de la ventana del modelo (`models.context_window`) en 3 o más llamadas sin compactar ni empezar sesión nueva |
| Muchas compactaciones | Una issue acumula 3 o más compactaciones (`initiator = compaction`; si el harness no las marca, caída del contexto > 50 % entre dos llamadas seguidas de la misma sesión, sin subagentes) |
| Esfuerzo alto en turnos cortos | Más del 30 % del coste de la semana va a turnos de ≤ 3 llamadas con esfuerzo `high` o `max` |
| Caché baja | Sesiones de 10 o más llamadas con tasa de caché < 50 % |
| Issue cara | Una issue entregada cuesta más de 2× la mediana de su tipo (con referencia, invariante 11) |

Cada observación enlaza a la ficha de la issue o a la sesión. Se ordenan por coste afectado y se muestran como mucho tres. Sin observaciones: "Nada destacable esta semana".

### Principios de UX

- **Cero estados vacíos mudos**: cada vacío explica el siguiente paso (p. ej. "Instala Forge: `curl …`").
- **Una acción principal por pantalla**, atajos de teclado en "Mi día".
- **Cifras siempre con su naturaleza**: badge "provisional" (mes abierto), "estimado" (Kiro/sin tokens), "calculado" (sin coste reportado).
- **Banner de cierre** desde el día 25 con nº de pendientes.
- Accesibilidad AA, colores de gráficos validados en claro/oscuro.
