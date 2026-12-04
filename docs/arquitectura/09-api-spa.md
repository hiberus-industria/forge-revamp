# 09 · API y SPA

## API REST

Fuente de verdad: `contracts/openapi.yaml`. Prefijo `/v1`. JSON, errores RFC 9457 (`application/problem+json`). Autenticación Bearer JWT de Keycloak. Paginación por cursor.

| Grupo | Endpoints | Quién |
|---|---|---|
| Ingesta | `POST /ingest/events` (lote ≤ 500, gzip; respuesta `{accepted, duplicated, rejected[]}`) | dispositivo |
| Dispositivos | `POST /devices` (registro), `POST /devices/heartbeat`, `GET /me/devices`, `DELETE /me/devices/{id}` | persona |
| Contexto | `GET /me/context?repo&branch&path` (destino + gasto de hoy) | dispositivo |
| Yo | `GET /me`, `PATCH /me` (opt-in títulos, raíz de trabajo), `PUT /me/credentials/redmine` | persona |
| Bandeja | `GET /me/inbox`, `POST /me/inbox/{groupKey}/assign` `{projectId, chargeCodeId?, remember: true}`, `POST /me/inbox/accept-suggestions`, `POST /me/inbox/{groupKey}/skip` | persona |
| Contexto activo | `POST /me/active-context`, `DELETE /me/active-context` | persona |
| Catálogo | `GET/POST/PATCH /clients`, `/projects`, `/products` (+ `/allocation-keys`), `GET /charge-codes?projectId`, `GET /work-items?q`, `GET /redmine/candidates` | lectura: todos · escritura: manager |
| Reglas | `GET/POST/DELETE /rules` (personales: dueño; globales: manager o creación desde bandeja) | persona/manager |
| Modelos | `GET /model-aliases?status=pending`, `PATCH /model-aliases/{raw}` | manager |
| Planes | `GET/POST/PATCH /plan-templates`, `/plan-assignments` | manager |
| Horas | `GET /me/timesheet?week=2026-W49`, `PATCH /me/timesheet/suggestions/{id}`, `POST /me/timesheet/confirm` `{week}` | persona |
| Periodos | `GET /periods`, `GET /periods/{p}/checklist`, `POST /periods/{p}/close`, `POST /periods/{p}/reopen {reason}` | manager |
| Dashboards | `GET /dashboards/home`, `/dashboards/projects`, `/dashboards/models`, `/dashboards/plans` (filtros: periodo, cliente, proyecto, persona*, herramienta) | *persona solo manager |
| Informes | `GET /reports/clients/{id}?period=…&format=json|pdf|xlsx` | manager |
| Coste PR | `GET /change-requests/{repo}/{n}/cost` | todos |
| Webhooks | `POST /webhooks/github` (firma HMAC) | GitHub |
| Distribución | `GET /install.sh`, `GET /install.ps1`, `GET /downloads/*`, `GET /cli/versions` | público |
| Salud | `GET /healthz`, `GET /admin/health` (recolectores con errores, jobs fallidos, alias pendientes) | público / manager |

**Autorización** (D10): middleware que aplica a cada consulta el ámbito de la persona: detalle propio siempre; agregados por cliente/proyecto para todos; detalle por persona solo `forge-manager`. Implementado en `application` (no en SQL ad hoc en controladores).

## SPA

React + Vite, TanStack Router (rutas tipadas) + TanStack Query (cliente generado de OpenAPI), shadcn/ui + Tailwind, ECharts. Login OIDC PKCE (`oidc-client-ts`). UI en español, `Intl` es-ES, modo claro/oscuro. Rendimiento: rutas con *lazy loading*; dashboards leen vistas materializadas.

### Pantallas

| Ruta | Pantalla | Perfil | Contenido clave |
|---|---|---|---|
| `/` | **Inicio** (D36) | todos | Consumo de mis planes (barras vs incluido + previsión fin de mes) · Mi gasto por proyecto (toggle Real / Plan / Catálogo) · Pendientes (bandeja, horas sin confirmar, días para cierre) · Proyectos que gestiono |
| `/bandeja` | **Bandeja** (D32) | todos | Grupos por carpeta/repo/issue, sugerencia, "Recordar" marcado, "Aceptar todas las sugerencias"; atajos de teclado como la TUI |
| `/horas` | **Mis horas** (D34) | todos | Rejilla semanal partida × día, editable, aviso de jornada, "Enviar a Redmine" |
| `/proyectos` | **Rentabilidad** (D20) | todos (agregado) | Por cliente/proyecto/partida: coste real, catálogo, horas Redmine, €/h IA, top PRs, tendencia |
| `/modelos` | **Eficiencia** | todos | Mix de modelos/herramientas, coste por PR, tasa de caché, coste por 1k tokens de salida |
| `/planes` | **Dimensionar planes** (D51) | manager | Uso vs incluido por persona-plan (3 meses), asientos sin uso, sugerencias explicadas |
| `/cierre` | **Cierre de mes** (D50) | manager | Checklist por persona, alias pendientes, botón cerrar/reabrir, historial |
| `/informes` | **Informe cliente** (D49) | manager | Vista previa + PDF/Excel |
| `/catalogo` | **Catálogo** | manager (escritura) | Clientes, proyectos (prerrelleno Redmine), productos y claves de reparto, repos, reglas globales, alias de modelos |
| `/ajustes` | **Ajustes** | todos | Clave Redmine, dispositivos (estado, último envío, errores), opt-in títulos, mis reglas |
| `/ajustes/planes` | **Planes** (D26) | manager | Plantillas y asignaciones por persona con vigencias y overrides |

### Principios de UX

- **Cero estados vacíos mudos**: cada vacío explica el siguiente paso (p. ej. "Instala Forge: `curl …`").
- **Una acción principal por pantalla**, atajos de teclado en bandeja y horas.
- **Cifras siempre con su naturaleza**: badge "provisional" (mes abierto), "estimado" (Kiro/sin tokens), "calculado" (sin coste reportado).
- **Banner de cierre** desde el día 25 con nº de pendientes.
- Accesibilidad AA, colores de gráficos validados en claro/oscuro.
