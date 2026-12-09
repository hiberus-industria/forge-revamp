# Progreso

> Documento vivo. Cada sesión lo lee al empezar y lo actualiza al terminar. Mantenerlo corto: lo cerrado se resume en una línea.

## Estado

| Paquete | Estado | Fecha | Notas |
|---|---|---|---|
| P1.1 Monorepo, contratos y CI | ⏳ pendiente | | |
| P1.2 Servidor base, autenticación y despliegue | ⏳ | | |
| P1.3a Ingesta en el servidor | ⏳ | | pista recolección |
| P1.3b Núcleo CLI y centro `~/forge` | ⏳ | | pista recolección |
| P1.4 Recolectores Claude Code y opencode | ⏳ | | pista recolección |
| P1.5 Recolectores Copilot CLI y VS Code | ⏳ | | pista recolección |
| P1.6 Daemon y servicio en los cuatro SO | ⏳ | | pista recolección |
| P1.7 Instalador, setup, doctor y releases | ⏳ | | pista recolección |
| P2.1 SPA base y pricing | ⏳ | | pista servidor, tras P1.3a (paralela a P1.3b–P1.7, D102) |
| P2.2 Valoración por consumo | ⏳ | | pista servidor |
| P2.3a Catálogo y Redmine (lectura) | ⏳ | | |
| P2.3b Motor de imputación | ⏳ | | |
| P2.3c GitHub: issues, ramas y campo Redmine | ⏳ | | adelantado de F3 (D85) |
| P2.4a Horas en el servidor y envío a Redmine | ⏳ | | |
| P2.4b Horas, Tu trabajo y Ajustes en la SPA | ⏳ | | |
| P2.4c Primeros pasos | ⏳ | | D102 |
| P2.4d Salud | ⏳ | | D105 |
| P2.5 CLI de imputación: statusline y toast | ⏳ | | 🚀 despliegue a los 7 tras este paquete |
| P3.1 PR: coste y resultado | ⏳ | | primero de F3 |
| P3.2 Dashboards: Proyectos y Equipo | ⏳ | | tras P3.4 |
| P3.3 Cierre mensual e informe cliente | ⏳ | | tras P3.1 (paralelo a P3.4 y P3.2) |
| P3.4 Unidad de trabajo: Issues, ficha y notas de la semana | ⏳ | | tras P3.1 |

Leyenda: ⏳ pendiente · 🔨 en curso · ✅ hecho · ⛔ bloqueado

## Sesión en curso

- Paquete:
- Plan (3-7 pasos):
- Siguiente paso concreto:

## Decisiones tomadas durante la implementación

(Formato: fecha · paquete · decisión · motivo. Si contradice un doc de arquitectura, actualizar también ese doc.)

- 2026-12-08 · pre-P1.1 · Bases del proyecto: decisiones de producto en `grilling/decisions.md` y arquitectura en `docs/architecture/` (01–10, ADR); plan en 3 fases y 20 paquetes.
- 2026-12-06 · pre-P2.1 · Dirección visual de la SPA «Lápiz y tinta» (cuaderno de trabajo, papel de ingeniería / plano azul, Recursive, lápiz = provisional y tinta = confirmado, confirmar el día en «Horas» como única animación orquestada). Ver `docs/design/visual-direction.md`; P2.1 la traduce a tokens de Tailwind/shadcn.
- 2026-12-08 · pre-P2.1 · Sin pantalla Personas y jornada fija para todos en la primera versión: 8,5 h de lunes a jueves, 7 h los viernes (D84). Se quitan `persons.daily_hours`, `GET/PATCH /persons` y `/settings/people`.
- 2026-12-08 · pre-P2.1 · Destino único: toda imputación va a una tarea Redmine; la issue GitHub es el camino automático y el desglose (D85). Se quitan reglas de carpeta y de repo, carpetas de trabajo (`~/forge/projects`, `forge folders`, `forge assign`), productos y claves de reparto, tarea por defecto y `attribution_splits`. Lo que no va por rama se asigna en «Horas» (agrupado solo dentro del día, recientes primero). `forge use` sigue como contexto activo, ahora hacia una tarea o issue.
- 2026-12-08 · pre-P2.1 · Nuevo paquete P2.3c (GitHub: issues, ramas y campo Redmine), adelantado de P3.1: sin reglas, la cadena rama → issue → tarea es la única imputación automática y debe estar antes del despliegue. P3.1 queda como «Coste por PR». Las issues entran en el selector de «Horas» y en `forge use` ya en F2.
- 2026-12-08 · pre-P2.1 · Ramas de integración detectadas solas (D75): rama por defecto, `main`/`master`/`develop`/`release/*` y todo destino de PR que no sea de una issue; sin importar PRs anteriores a la instalación. Se quitan la pestaña Repositorios del catálogo, `PATCH /repositories` y `repositories.long_lived_branches`; `change_requests` gana `base_branch`.
- 2026-12-08 · pre-P2.1 · Sin actividad Redmine en Forge (D87): las entradas se envían sin `activity_id` y Redmine pone su predeterminada. Se quitan la actividad por proyecto del catálogo (`meta.activityId`), `GET /redmine/activities` y la lectura de `time_entry_activities`. Era un resto de D68 que sobrevivió a D85.
- 2026-12-08 · pre-P1.1 · Nuevo planteamiento (D88–D94): Forge, además de imputar, ayuda al equipo a aprender; la issue es la unidad de análisis. Contrato con `initiator` y `effort`; señales de resultado de PR, issue y Redmine (App con *Checks* y *Actions: read*); ficha de la issue, Equipo (las cinco vistas de eficiencia), notas de la semana con cinco reglas fijas, aviso de contexto en la statusline y referencia de lo normal en la PR; managers ven todo, incluidas comparaciones entre personas (D92); tipo de issue y retro mensual (D93); D4 con lista blanca. Lo descartado, en D94. Plan: 20 paquetes, P3.1 pasa a «PR: coste y resultado» y nace P3.4. Actualizados visión, decisiones, 02, 03, 04, 05, 07, 08, 09, 10, ADR-12, fases, DESIGN y visual-direction.
- 2026-12-08 · pre-P1.4 · Investigación de viabilidad de datos por harness y de señales de resultado (GitHub, Redmine, git) en `docs/research/telemetry-feasibility.md`. Correcciones aplicadas en `04-acl.md`: Copilot CLI en esquema 10 con `initiator` nulo en filas antiguas, VS Code v0.79 (`invoke_agent` trae repo activo, `input_tokens` incluye caché según el código, spans de NES), opencode v2.4 (`session_part`, gasto de títulos sin fila de mensaje, tokens de contexto), principio 7 de lista blanca de campos. Plugin de opencode con API v2 y aviso de `CLAUDE_CODE_SKIP_PROMPT_HISTORY` en `doctor` (08-cli).
- 2026-12-08 · pre-P2.1 · «Lápiz y tinta» es solo visual: los textos de la interfaz no dicen «a lápiz», «en tinta» ni «entintar». Se usa sin confirmar / confirmado para el día y provisional / definitivo para las cifras del mes. Regla en `DESIGN.md` y `visual-direction.md`; prototipo y lienzo publicado actualizados.
- 2026-12-08 · pre-P2.1 · Pantallas y navegación por el relato de D88 (D95): Tu trabajo como inicio (la semana contada por sus issues, notas de la semana al margen y gasto del mes, D36, D82), Issues y su ficha, Equipo (las cinco vistas de eficiencia y la retro), Horas (la revisión diaria), Gestión con Proyectos, Cierre de mes y Catálogo; el informe de cliente fuera del menú; contadores de pendientes en el menú, sin banners. Dirección visual «libro de obra» (el trazo de la issue como elemento común, notas al margen) y sistema común del prototipo (`forge.css`, `sync-css.py`, comprobación `a=audit`). Rutas `/work-items` y `/team`; API `GET /dashboards/{home,work-items,projects,team}`. Actualizados decisiones, 01, 03, 05, 06, 07, 08, 09, 10, ADR, fases, `DESIGN.md`, `tokens.md`, `visual-direction.md` y el README del prototipo.
- 2026-12-08 · pre-P2.1 · Statusline y comentario de la PR con menos texto (D33, D37): `◆ #4821 hoy 11,30 €`, `◇ sin tarea`, `◇ ayer sin confirmar`, `▲ contexto 78 %`; el comentario lleva total, desglose por herramienta, tarea Redmine y lo normal del tipo con enlace a la ficha. Los días sin confirmar no bloquean el cierre (D50).
- 2026-12-09 · pre-P2.1 · Canales sin pantalla (D96): `channel_mappings` es un seed que se cambia por migración; se quitan la sección Canales del Catálogo y la escritura de `/channel-mappings`. La suscripción sigue sin viajar en el evento (se resuelve en el servidor para poder corregir y revalorar). Actualizados decisiones, 06, 07, 09, fase 2, `visual-direction.md` y el prototipo.
- 2026-12-09 · pre-P2.1 · «Tarifa API» en vez de «precio catálogo» (D97): «catálogo» tenía dos significados (la cifra de referencia y los datos de imputación). Se renombran la cifra en docs y prototipo y sus columnas (`api_cost_*`, `api_price_provider`, alias `unpriced`); «Catálogo» queda para clientes, proyectos y suscripciones.
- 2026-12-09 · pre-P1.1 · Revisión completa de la documentación antes de implementar. Decisiones D98–D102: issue (análisis) y tarea (contabilidad) se resuelven por separado y la issue de la rama se conserva al imputar a mano o con `forge use` (D98); definición de issue entregada (D99); fecha objetivo de cierre = 2.º día laborable del mes siguiente (D100); opencode, medido en una BD real: el coste de LiteLLM viene de la configuración global de opencode, el gasto de títulos sin fila (0,05 %) no se recupera y con `github-copilot` a coste 0 no se envían créditos (D101); P2.1 tras P1.3a, migraciones solo en la pista de servidor, valoración e imputación como barridos y nuevo P2.4c (Primeros pasos y `/admin/health`), 21 paquetes (D102). Número de issue en la rama con prefijo opcional (`feat/56-…`, nunca `release/*`). «Dispositivos» (no «Equipos») para las máquinas en Ajustes, docs y prototipo, para no confundirlo con la pantalla Equipo. Restos corregidos: «Coste / Tarifa API» y `mode=cost|api` en Proyectos, el informe marca Cierre de mes, `forge assign`, `splits`, `fx_rate_date`, `PATCH /v1/me`, canales por migración, contraste ≥ 5:1, D11 y D94. El lienzo publicado del prototipo está pendiente de volver a publicar.

- 2026-12-09 · pre-P1.1 · Riesgos sin tratar de la revisión: `initiator` estable en Claude Code (principal antes que `subagents/`); supuesto explícito de que la imputación automática solo cubre los repos de la organización con la App (D28); plan para Remote-WSL si no se ejecuta `server-env-setup` (D76); modelos sin precio en suscripciones USD a 0 € pero visibles en Cierre e informe (D103); prerrequisitos de GitHub (campo «Redmine», tipos de issue) como tareas.
- 2026-12-09 · pre-P1.1 · Cambios de formato en los harnesses (D104): un formato desconocido retrasa datos, no los pierde. Registro malformado → se cuenta y el cursor avanza; formato no reconocido, > 20 % malformados (≥ 20) o fuente activa sin datos 24 h → recolector en pausa sin mover el cursor, reintento al arrancar y cada hora. Rango probado por recolector (versión no probada se lee y se revisa una vez), comprobaciones de sentido fijas, VS Code no se trunca en pausa ni con errores, relectura pedida por un manager vía respuesta del heartbeat (`resync_requests`), `parserRev` mayor también en meses cerrados vía ajustes (D55), `forge debug schema` (solo estructura), avisos en `forge status`, statusline, toast, contador de Ajustes, `/admin/health` y checklist de cierre. Actualizados decisiones (D33, D55, D56, D65, D95, riesgo 1), 03, 04, 06, 07, 08, 09, 10, ADR-01, fases 1–3, `DESIGN.md`, `visual-direction.md` y el prototipo (Ajustes con una herramienta en pausa, statusline, contador de Ajustes a 2).

- 2026-12-09 · pre-P1.1 · Pantalla de Salud para managers (D105): `/health` en Gestión con recolección por harness y versión (días que quedan antes de perder datos), relecturas, dispositivos, imputación y servidor (trabajos fallidos y último barrido de valoración e imputación, con pendientes por motivo, `sweep_runs`). Contador en el menú; Cierre de mes enlaza a Salud. Primeros pasos queda en P2.4c y Salud pasa a P2.4d: 22 paquetes. Actualizados decisiones (D69, D95, D102), 07, 09, 10, fases, `DESIGN.md`, `visual-direction.md` y el prototipo (`Health.dc.html`).

- 2026-12-09 · pre-P1.1 · Reglas de lectura (D106) y límite de contexto y compactaciones de Claude Code (D107). Nuevo `architecture/11-insights.md` con todo texto o color calculado: lo normal, las cinco notas (hecho + consejo fijo, una por issue; R3 pasa a medirse por issue), titulares por pantalla, catálogo fijo de cuatro hallazgos de Equipo, trazo típico, notas de Proyectos (variación y concentración), estados de dispositivo desde el heartbeat («sin conexión» en vez de «sin envíos»), todos los umbrales y lo descartado. Un solo umbral de contexto (70 %) y una sola definición de sesión con contexto alto. Prueba real con Claude Code 2.1.340: la compactación va a `subagents/model-calls/` (su coste se perdía), `/clear` abre sesión nueva, en `-p` no hay `origin`; Copilot fija el prompt máximo por modelo (200.000 en Claude Opus 5.5) → `contextLimit` opcional en el contrato y límite efectivo en el servidor (`v_context_limits`). Actualizados decisiones (D95, D105), AGENTS, 03, 04, 07, 09, 10, ADR-12, fases 1–3, investigación, `visual-direction.md` y el prototipo (Tu trabajo, Issues, ficha, Equipo, Proyectos, Salud, Ajustes, Estados vacíos). El lienzo publicado está pendiente de volver a publicar.

- 2026-12-09 · pre-P1.1 · Calendario laboral (D108): la jornada de cada día sale de un YAML por año con festivos y días de jornada reducida (intensiva de julio y agosto, semana del Pilar, Nochebuena), copiado del calendario de RRHH y validado contra sus totales mensuales. `WorkCalendar` en `shared/kernel`; sin tabla. El recordatorio de días sin confirmar ya no depende del calendario. Actualizados D84, D100, 02, 03, 05, 06, 07, 09, 11, `visual-direction.md` y P2.4a/P2.4d.

## Dudas abiertas

- [x] P1.5 · Conversión `nano_aiu` → créditos: créditos = nano/1e9, USD = nano/1e11 (verificado: docs GitHub + opencode + 1742/1742 filas locales). Ver 04-acl.
- [x] P1.5 · VS Code: repo/rama en span `invoke_agent`; fallback `workspaceStorage`; WSL vía `server-env-setup`. Ver 04-acl. Quedan 4 comprobaciones con ficheros reales (listadas en 04-acl).
- [x] P1.4 · Esquema `opencode.db` v2 verificado (tablas, JSON paths, completitud, WAL, query incremental). opencode no guarda rama → reflog (D66). Ver 04-acl.
- [x] Dominio público: `forge.devhi.com.es`, accesible desde internet (necesario para webhooks de GitHub).
- [x] P2.3a · Redmine: la clave de un miembro devuelve las imputaciones de todos (verificado 2026-12-06, D52).
- [x] Doble conteo VS Code verificado con prueba real (2026-12-06): Copilot SDK duplicado en el OTEL del Agent Host (no se activa), logs del extension host repiten tokens (se ignoran), spans sin repo (se saca de la carpeta). Ver 04-acl.
- [x] Modo *native* del agente Claude de VS Code aclarado (docs VS Code + código): se activa al elegir un modelo del grupo Anthropic y usa las credenciales del `claude` CLI, incluido el login de suscripción (en Hiberus, Claude Enterprise). Ver 04-acl § Doble conteo.
- [ ] P1.5 · Comprobaciones con ficheros reales: sesión *native* con `requestId`, (c) `server-env-setup` en Remote-WSL, (d) caché en `input_tokens`, (e) carpeta desde el `workspaceStorage` de Windows en WSL, truncado del fichero OTEL en Windows con VS Code abierto.
- [ ] P1.6 · Verificar que VS Code Remote-WSL ejecuta `server-env-setup` al arrancar (lanza `forge daemon --ensure`). Si no: `~/.profile` y, si tampoco, Remote-WSL fuera del MVP con aviso en `doctor` (D76).
- [ ] P1.7 · Verificar en equipos de Hiberus con antivirus activo: instalación, actualización y reinicio sin bloqueos ni avisos de SmartScreen (D64).
- [x] Cierre de mes · Los días con uso sin confirmar **no bloquean** el cierre: el manager confirma que cierra con ellos como están (imputados por rama o «Sin imputar», sin horas enviadas). Solo bloquean los modelos sin decidir y los usos sin valorar (D50, 2026-12-08).
- [x] *Fast mode* = 2× sobre todos los componentes (documentación oficial de Anthropic, 2026-12-06). Ver 06.
- [x] Keycloak y Postgres los gestiona el equipo: realm como código y Postgres ≥ 15 son tareas de P1.2, no dependencias externas.
- [x] P1.4 · opencode con proveedor `github-copilot`: en versiones antiguas reporta `cost = 0` con tokens; créditos = `cost × 100` solo si `cost > 0`, si no los calcula el servidor (D101, 2026-12-09).
- [ ] Antes de P2.3c · Crear el campo numérico «Redmine» en los GitHub Projects de la organización (D67) y explicar al equipo que se rellena al crear o triagear cada issue.
- [ ] Antes de P3.4 · Configurar los tipos de issue de la organización (Bug, Feature, Task…) y pedir que toda issue lleve tipo (D93).
- [ ] Datos de acceso de la GitHub App (crear la App en la organización antes de P2.3c). Permisos y webhooks en `04-acl.md` § GitHub (incluidos *Projects: read*, D67, y *Checks* y *Actions: read*, D90).
- [x] Keycloak es accesible desde internet (2026-12-06).
- [x] Redmine: no se usan subproyectos (2026-12-06).
- [x] Plan · La lectura de GitHub (issues, ramas vinculadas, campo «Redmine») se adelanta a F2 como P2.3c, antes del despliegue; en F3, P3.1 queda solo con el coste por PR (2026-12-08).
- [ ] P2.4a · Comprobar por API que `POST /time_entries.json` sin `activity_id` crea la entrada con la actividad predeterminada (en la web sale rellena; D87). Si la rechaza, leer la predeterminada de `/enumerations/time_entry_activities.json` (`is_default`) y enviarla.
- [x] Antes de P2.4a · **Festivos y jornada**: calendario laboral por año en `server/config/work-calendar/AAAA.yaml`, copiado del PDF de RRHH y validado contra sus totales mensuales (D108, 2026-12-09). 2026 cargado.
- [ ] Antes del 31-12-2026 · Pedir a RRHH el calendario laboral de Zaragoza de 2027 y crear `2027.yaml` (lo necesita la fecha objetivo del cierre de diciembre, D100). Comprobar sus totales con los del PDF.
- [ ] P2.2 · models.dev: comprobar que publica precios > 0 para `github-copilot`; si no, el Copilot calculado por tokens usa `api_price_provider`.
- [x] Antes de P1.4 · Ampliación de la captura y nueva redacción de D4: decidido en D88–D94 (2026-12-08).
- [ ] Tras el primer mes de uso · Revisar los umbrales de D104 (20 % de malformados con ≥ 20 registros, 24 h de fuente activa sin datos) con los falsos positivos reales; están en `config.toml` del CLI.
- [x] P1.4 · Claude Code: la llamada de compactación **no** es una línea `assistant`; va a `<sesión>/subagents/model-calls/calls.jsonl.record` con su `usage` (verificado con una compactación manual en 2.1.340, 2026-12-09). El recolector la lee como `initiator = compaction` y se quita la heurística de caída del contexto (D107).
- [ ] P1.4 · Confirmar con una compactación **automática** real que su llamada también va a `model-calls`, desde qué versión existe el fichero y qué otros `source` aparecen (`04-acl.md` § Claude Code).
- [ ] P1.5 · Confirmar en un fichero OTEL real que el span `chat` trae `copilot_chat.request.max_prompt_tokens` (`contextLimit`, D107).
- [ ] Tras el primer mes de uso · Revisar los umbrales de las reglas de lectura (`11-insights.md` § 9) con datos reales.
- [x] Antes de P3.2/P3.4 · Diseñar Issues, ficha de la issue, Equipo y notas de la semana en el prototipo. Hecho el 2026-12-08: `Issues.dc.html`, `WorkItem.dc.html`, `Efficiency.dc.html` (Equipo), notas al margen en `Home.dc.html` (Tu trabajo) y statusline y comentario de la PR en `EmptyStates.dc.html`. Ver `visual-direction.md`.
- [x] P1.4 · opencode: gasto de títulos y `generate` sin fila de mensaje. Medido: 0,05 % del coste; no se recupera (D101, 2026-12-09).
- [ ] D30 · Los logs de Copilot CLI muestran OTel configurado por managed settings de la organización (`exporter=otlp-http`, sin captura de contenido, exportación fallando). Confirmar con IT si hay configuración gestionada de Copilot CLI (D30 solo comprobó VS Code) y si afecta a la lectura local.
- [x] Prototipo · Issues va en `/work-items` (API `GET /dashboards/work-items`) y los nombres de pantalla del prototipo son los de la app: Tu trabajo (`/`), Issues, Equipo (`/team`), Horas (`/timesheet`), Proyectos (`/projects`), Cierre de mes, Catálogo, Ajustes; el informe de cliente sale del menú (D95, 2026-12-08).

## Verificaciones manuales de instalación (P1.7, en equipos de Hiberus)

| SO | Instalación sin avisos del antivirus | `forge update` | Servicio tras reinicio y tras matar el proceso | doctor ✓ |
|---|---|---|---|---|
| macOS | | | | |
| Windows | | | | |
| WSL2 | | | | |
| Linux | | | | |
