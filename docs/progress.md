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
| P2.1 SPA base y pricing | ⏳ | | pista servidor (paralela a P1.3a–P1.7) |
| P2.2 Valoración por consumo | ⏳ | | pista servidor |
| P2.3a Catálogo y Redmine (lectura) | ⏳ | | |
| P2.3b Motor de imputación | ⏳ | | |
| P2.3c GitHub: issues, ramas y campo Redmine | ⏳ | | adelantado de F3 (D85) |
| P2.4a "Mi día" en el servidor y envío a Redmine | ⏳ | | |
| P2.4b "Mi día" en la SPA, Inicio y Ajustes | ⏳ | | |
| P2.5 CLI de imputación: statusline y toast | ⏳ | | 🚀 despliegue a los 7 tras este paquete |
| P3.1 PR: coste y resultado | ⏳ | | primero de F3 |
| P3.2 Dashboards (con Eficiencia) | ⏳ | | tras P3.4 |
| P3.3 Cierre mensual e informe cliente | ⏳ | | tras P3.1 (paralelo a P3.4 y P3.2) |
| P3.4 Unidad de trabajo: ficha y Mi semana | ⏳ | | tras P3.1 |

Leyenda: ⏳ pendiente · 🔨 en curso · ✅ hecho · ⛔ bloqueado

## Sesión en curso

- Paquete:
- Plan (3-7 pasos):
- Siguiente paso concreto:

## Decisiones tomadas durante la implementación

(Formato: fecha · paquete · decisión · motivo. Si contradice un doc de arquitectura, actualizar también ese doc.)

- 2026-12-08 · pre-P1.1 · Bases del proyecto: decisiones de producto en `grilling/decisions.md` y arquitectura en `docs/architecture/` (01–10, ADR); plan en 3 fases y 18 paquetes (19 desde P2.3c).
- 2026-12-06 · pre-P2.1 · Dirección visual de la SPA «Lápiz y tinta» (cuaderno de trabajo, papel de ingeniería / plano azul, Recursive, lápiz = provisional y tinta = confirmado, «Mi día» como único momento orquestado). Ver `docs/design/visual-direction.md`; P2.1 la traduce a tokens de Tailwind/shadcn.
- 2026-12-08 · pre-P2.1 · Sin pantalla Personas y jornada fija para todos en la primera versión: 8,5 h de lunes a jueves, 7 h los viernes (D84). Se quitan `persons.daily_hours`, `GET/PATCH /persons` y `/settings/people`.
- 2026-12-08 · pre-P2.1 · Destino único: toda imputación va a una tarea Redmine; la issue GitHub es el camino automático y el desglose (D85). Se quitan reglas de carpeta y de repo, carpetas de trabajo (`~/forge/projects`, `forge folders`, `forge assign`), productos y claves de reparto, tarea por defecto y `attribution_splits`. Lo que no va por rama se asigna en "Mi día" (agrupado solo dentro del día, recientes primero). `forge use` sigue como contexto activo, ahora hacia una tarea o issue.
- 2026-12-08 · pre-P2.1 · Nuevo paquete P2.3c (GitHub: issues, ramas y campo Redmine), adelantado de P3.1: sin reglas, la cadena rama → issue → tarea es la única imputación automática y debe estar antes del despliegue. P3.1 queda como «Coste por PR». Las issues entran en el selector de "Mi día" y en `forge use` ya en F2.
- 2026-12-08 · pre-P2.1 · Ramas de integración detectadas solas (D75): rama por defecto, `main`/`master`/`develop`/`release/*` y todo destino de PR que no sea de una issue; sin importar PRs anteriores a la instalación. Se quitan la pestaña Repositorios del catálogo, `PATCH /repositories` y `repositories.long_lived_branches`; `change_requests` gana `base_branch`.
- 2026-12-08 · pre-P2.1 · Sin actividad Redmine en Forge (D87): las entradas se envían sin `activity_id` y Redmine pone su predeterminada. Se quitan la actividad por proyecto del catálogo (`meta.activityId`), `GET /redmine/activities` y la lectura de `time_entry_activities`. Era un resto de D68 que sobrevivió a D85.
- 2026-12-08 · pre-P1.1 · Nuevo planteamiento (D88–D94): Forge, además de imputar, ayuda al equipo a aprender; la issue es la unidad de análisis. Contrato con `initiator` y `effort`; señales de resultado de PR, issue y Redmine (App con *Checks* y *Actions: read*); ficha de la issue, Eficiencia (sale del backlog), Mi semana con cinco reglas fijas, aviso de contexto en la statusline y referencia de mediana en la PR; managers ven todo, incluidas comparaciones entre personas (D92); tipo de issue y retro mensual (D93); D4 con lista blanca. Lo descartado, en D94. Plan: 20 paquetes, P3.1 pasa a «PR: coste y resultado» y nace P3.4. Actualizados visión, decisiones, 02, 03, 04, 05, 07, 08, 09, 10, ADR-12, fases, DESIGN y visual-direction.
- 2026-12-08 · pre-P1.4 · Investigación de viabilidad de datos por harness y de señales de resultado (GitHub, Redmine, git) en `docs/research/telemetry-feasibility.md`. Correcciones aplicadas en `04-acl.md`: Copilot CLI en esquema 10 con `initiator` nulo en filas antiguas, VS Code v0.79 (`invoke_agent` trae repo activo, `input_tokens` incluye caché según el código, spans de NES), opencode v2.4 (`session_part`, gasto de títulos sin fila de mensaje, tokens de contexto), principio 7 de lista blanca de campos. Plugin de opencode con API v2 y aviso de `CLAUDE_CODE_SKIP_PROMPT_HISTORY` en `doctor` (08-cli).
- 2026-12-08 · pre-P2.1 · «Lápiz y tinta» es solo visual: los textos de la interfaz no dicen «a lápiz», «en tinta» ni «entintar». Se usa sin confirmar / confirmado para el día y provisional / definitivo para las cifras del mes. Regla en `DESIGN.md` y `visual-direction.md`; prototipo y lienzo publicado actualizados.

## Dudas abiertas

- [x] P1.5 · Conversión `nano_aiu` → créditos: créditos = nano/1e9, USD = nano/1e11 (verificado: docs GitHub + opencode + 1742/1742 filas locales). Ver 04-acl.
- [x] P1.5 · VS Code: repo/rama en span `invoke_agent`; fallback `workspaceStorage`; WSL vía `server-env-setup`. Ver 04-acl. Quedan 4 comprobaciones con ficheros reales (listadas en 04-acl).
- [x] P1.4 · Esquema `opencode.db` v2 verificado (tablas, JSON paths, completitud, WAL, query incremental). opencode no guarda rama → reflog (D66). Ver 04-acl.
- [x] Dominio público: `forge.devhi.com.es`, accesible desde internet (necesario para webhooks de GitHub).
- [x] P2.3a · Redmine: la clave de un miembro devuelve las imputaciones de todos (verificado 2026-12-06, D52).
- [x] Doble conteo VS Code verificado con prueba real (2026-12-06): Copilot SDK duplicado en el OTEL del Agent Host (no se activa), logs del extension host repiten tokens (se ignoran), spans sin repo (se saca de la carpeta). Ver 04-acl.
- [x] Modo *native* del agente Claude de VS Code aclarado (docs VS Code + código): se activa al elegir un modelo del grupo Anthropic y usa las credenciales del `claude` CLI, incluido el login de suscripción (en Hiberus, Claude Enterprise). Ver 04-acl § Doble conteo.
- [ ] P1.5 · Comprobaciones con ficheros reales: sesión *native* con `requestId`, (c) `server-env-setup` en Remote-WSL, (d) caché en `input_tokens`, (e) carpeta desde el `workspaceStorage` de Windows en WSL, truncado del fichero OTEL en Windows con VS Code abierto.
- [ ] P1.6 · Verificar que VS Code Remote-WSL ejecuta `server-env-setup` al arrancar (lanza `forge daemon --ensure`).
- [ ] P1.7 · Verificar en equipos de Hiberus con antivirus activo: instalación, actualización y reinicio sin bloqueos ni avisos de SmartScreen (D64).
- [ ] Cierre de mes · ¿Los días con uso sin confirmar **bloquean** el cierre? En el prototipo no bloquean: el manager marca que lo entiende y esos días se cierran como están (imputados por rama o «Sin imputar», sin horas enviadas). Solo bloquean los modelos sin decidir y los usos sin valorar. Opción más simple y reversible; confirmar antes de P3.
- [x] *Fast mode* = 2× sobre todos los componentes (documentación oficial de Anthropic, 2026-12-06). Ver 06.
- [x] Keycloak y Postgres los gestiona el equipo: realm como código y Postgres ≥ 15 son tareas de P1.2, no dependencias externas.
- [ ] P1.4 · opencode con proveedor `github-copilot`: confirmar con datos reales que `cost × 100` = créditos exactos.
- [ ] Datos de acceso de la GitHub App (crear la App en la organización antes de P2.3c). Permisos en 04-acl: *Contents: read*, Projects *read* (D67).
- [x] Keycloak es accesible desde internet (2026-12-06).
- [x] Redmine: no se usan subproyectos (2026-12-06).
- [x] Plan · La lectura de GitHub (issues, ramas vinculadas, campo «Redmine») se adelanta a F2 como P2.3c, antes del despliegue; en F3, P3.1 queda solo con el coste por PR (2026-12-08).
- [ ] P2.4a · Comprobar por API que `POST /time_entries.json` sin `activity_id` crea la entrada con la actividad predeterminada (en la web sale rellena; D87). Si la rechaza, leer la predeterminada de `/enumerations/time_entry_activities.json` (`is_default`) y enviarla.
- [ ] P2.2 · models.dev: comprobar que publica precios > 0 para `github-copilot`; si no, el Copilot calculado por tokens usa `catalog_provider`.
- [x] Antes de P1.4 · Ampliación de la captura y nueva redacción de D4: decidido en D88–D94 (2026-12-08).
- [ ] P1.4 · Claude Code: ¿la llamada de compactación aparece como línea `assistant`? Si no, `initiator = compaction` no existe en Claude Code y Mi semana deduce la compactación por la caída del contexto (`09-api-spa.md`).
- [x] Antes de P3.2/P3.4 · Diseñar Ficha de la issue, Eficiencia y Mi semana en el prototipo. Hecho el 2026-12-08: `WorkItem.dc.html`, `Efficiency.dc.html`, bloque «Tu semana» en Inicio y statusline y comentario de la PR en Estados vacíos y avisos. Ver `visual-direction.md`.
- [ ] P1.4 · opencode: gasto de títulos y `generate` sin fila de mensaje (suma a `session_v2.cost`). ¿Evento de ajuste por sesión (total de sesión − Σ mensajes) con clave determinista por incremento? Opción simple: emitir un evento por cada aumento del delta.
- [ ] D30 · Los logs de Copilot CLI muestran OTel configurado por managed settings de la organización (`exporter=otlp-http`, sin captura de contenido, exportación fallando). Confirmar con IT si hay configuración gestionada de Copilot CLI (D30 solo comprobó VS Code) y si afecta a la lectura local.
- [ ] Prototipo · La pantalla Issues (`Issues.dc.html`, lista de issues propias y del equipo) no tiene ruta ni endpoint en `09-api-spa.md`. Decidir la ruta (¿`/work-items`?) y su API antes de P3.x. Igual con los nombres de navegación nuevos del prototipo (Tu trabajo, Horas, Proyectos, Equipo) frente a los de `09` (Inicio, Mi día, Rentabilidad, Eficiencia).

## Verificaciones manuales de instalación (P1.7, en equipos de Hiberus)

| SO | Instalación sin avisos del antivirus | `forge update` | Servicio tras reinicio y tras matar el proceso | doctor ✓ |
|---|---|---|---|---|
| macOS | | | | |
| Windows | | | | |
| WSL2 | | | | |
| Linux | | | | |
