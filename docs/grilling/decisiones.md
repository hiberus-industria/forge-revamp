# Forge — Registro de decisiones (grilling de requisitos)

> Equipo Industria 5.0 (Hiberus), 7 personas: PMs, QAs, developers, managers.
> Objetivo: observabilidad del gasto IA por harness y su imputación a cliente/proyecto/tarea, sin APIs administrativas de los vendors.

## Contexto confirmado

| Herramienta | Modelo de cobro | Notas |
|---|---|---|
| GitHub Copilot Enterprise | AI Credits (1 crédito = 0,01 $), 3.900/asiento/mes | Algunos usuarios tienen límite superior (budget extra). Completions gratis. |
| Kiro Pro+ | 2.000 créditos/mes (40 $), extra 0,04 $/crédito | No expone tokens → precio catálogo solo **estimado**. |
| Claude Enterprise | Asiento + uso a tarifa API | Coste catálogo ≈ coste real (salvo descuento contractual). |
| LiteLLM corporativo → TensorX | Pago por token | Se usa **vía opencode v2**. Etiquetable con `x-litellm-tags`. |

Harnesses: opencode v2, Copilot CLI, Claude Code CLI, Kiro CLI, VS Code (Copilot). SO: macOS, Linux, Windows, WSL2; un perfil puede usar varias máquinas.

## Decisiones

| # | Tema | Decisión |
|---|---|---|
| D1 | Catálogo cliente/proyecto | **Propio en la tool**, mapeado a Redmine y GitHub. |
| D2 | Granularidad | Cliente → proyecto → tarea Redmine → issue/PR GitHub, **siempre que sea posible** (niveles opcionales). |
| D3 | Valoración | Triple: unidades del plan (créditos/tokens), € equivalentes en el plan (+ exceso si aplica y está permitido), y **precio catálogo** del proveedor del modelo vía API. Incluir coste de asiento prorrateado. Eventos guardados en unidades brutas; valoración separada con tarifas fechadas + tipo de cambio. |
| D4 | Privacidad | Solo metadatos. Resumen/título **opt-in** y sin coste IA extra (reutilizar títulos que ya genera el harness). |
| D5 | Atribución | **Reglas automáticas + bandeja** de pendientes en la SPA con sugerencias; contexto activo como override opcional. |
| D6 | Instalación | CLI + daemon **sin permisos de admin**, instalación con un comando (`curl … \| bash`, equivalente PowerShell en Windows). |
| D7 | Redmine | **Leer** proyectos/tareas y **sugerir** entradas de horas que el usuario confirma. El coste IA vive en la tool. |
| D8 | Infra | Servidor Hetzner del área (Docker) + **PostgreSQL** + **Keycloak** centralizado. |
| D9 | Precios | Preferir **APIs públicas de precios** de modelos frente a tabla maestra manual (curar solo lo que no exista: tarifas GitHub/Kiro, límites por usuario). |

| D10 | Visibilidad | Cada persona ve su detalle; todos ven agregados por cliente/proyecto; managers ven detalle por persona. |
| D11 | GitHub | Enlazar sesiones ↔ issues/PRs (rama, `#123`) + **comentario/check de coste IA en cada PR**. Descartado: coding agent cloud y labels/Projects. |
| D12 | Teams | **Fuera del MVP.** |
| D13 | Presupuesto | **Solo informativo** (dashboards), sin presupuestos ni alertas. |
| D14 | Multi-máquina | `forge login` con device flow de Keycloak; cada máquina (incl. cada distro WSL2) es un dispositivo vinculado a la persona. Daemon user-space: LaunchAgent (macOS), `systemd --user` (Linux/WSL), tarea programada de usuario (Windows). |
| D15 | Fuente de precios | **models.dev** principal (MIT), LiteLLM JSON como fallback; snapshot diario en Postgres para valoración fechada. Curado manual solo: multiplicadores Kiro, tarifas/límites de plan por persona. |

| D16 | Superficies | **Solo los harnesses listados** (PMs/QAs incluidos). Sin claude.ai web/desktop ni Copilot web. |
| D17 | Coste en PR | **GitHub App** (⚠️ requiere aprobación de admin de la org GitHub de Hiberus → dependencia externa; plan B: Action reutilizable contra el mismo endpoint). |
| D18 | Redmine auth | **Clave de acceso a la API personal** de cada usuario (Redmine › *Mi cuenta* › *Clave de acceso a la API*), enviada en cabecera `X-Redmine-API-Key` y cifrada en Postgres. Forge actúa **como el propio usuario** con sus permisos (ve sus proyectos, imputa con su permiso *Imputar tiempo*). Sin cuenta de administración ni `X-Redmine-Switch-User`. REST API ya habilitada en la instancia ✅. |
| D19 | MVP harnesses | Claude Code, opencode v2 + LiteLLM, Copilot (CLI + VS Code). **Kiro → fase 2.** |

| D20 | Dashboards MVP | Las 4 decisiones: **dimensionar planes**, **rentabilidad de proyecto** (coste IA vs horas Redmine), **eficiencia de modelos/harness**, **informe mensual por cliente** para repercutir. |
| D21 | Cierre | **Cierre mensual**: imputaciones y valoración congeladas; reapertura solo manager. |
| D22 | Flujo PM | **Carpeta por cliente/proyecto**: la primera asignación en bandeja crea regla carpeta→proyecto y no vuelve a preguntar. |
| D23 | Catálogo | Pre-rellenado desde **proyectos Redmine** del usuario; managers/PMs completan cliente y gobiernan el catálogo; cualquiera crea reglas de mapeo personales desde la bandeja. |

| D24 | Stack | CLI/daemon en **Go** (binario estático por SO; `curl \| bash` y `irm \| iex`), con **Bubble Tea** (Charm) donde aporte UX/microinteracciones "wow" (login, bandeja en terminal, estado). Backend + SPA en **TypeScript**; Postgres; Keycloak OIDC. |
| D25 | Backfill | Al instalar, importar desde el **día 1 del mes en curso**; entra en bandeja. |
| D26 | Planes | **Forge gestiona planes de forma explícita** (sin inferencia): plantillas por plan (precio asiento, créditos incluidos, precio extra) + **asignación por persona con fecha de vigencia y overrides** (p.ej. límite Copilot superior). Edición cómoda en SPA por manager. Se asume duplicidad con la tool corporativa (7 personas, coste bajo). |
| D27 | Despliegue | **Todo el equipo (7) desde el día 1**, sin piloto. Implica: instalador y bandeja muy pulidos antes del lanzamiento. |

| D28 | Org GitHub | **La org la gestiona el área** → GitHub App sin dependencia externa. |
| D29 | LiteLLM | **Sin integración directa** (ni cabeceras, ni tags, ni endpoints): solo el coste/tokens que exponga el harness (opencode v2). Si opencode reporta 0 $ (proveedor custom sin precio), Forge valora tokens × precio del proveedor `tensorx` de **models.dev** (sin tabla manual). |
| D30 | Managed settings | Situación desconocida → **diseñar para el peor caso**: lectura de ficheros locales como fuente garantizada, OTEL como mejora; `forge doctor` detecta si la config de telemetría está siendo pisada. |

### Defaults asumidos (sin pregunta; revisar si no encajan)

- Tipo de cambio USD→EUR diario (BCE), guardado por fecha y congelado en el cierre.
- Evento sin proyecto resoluble → bandeja; categorías internas no facturables en catálogo (Interno, Formación, Preventa).
- Daemon con cola local persistente (offline-first): si no hay red, encola y reenvía.
- Identificadores de sesión del harness como clave de deduplicación (re-imports idempotentes).
- Rutas/carpetas se envían normalizadas (hash opcional de path) — solo metadatos (D4).

## Hallazgos técnicos por harness

| Harness | Fuente principal | Tokens | Coste | Etiqueta proyecto |
|---|---|---|---|---|
| Claude Code | OTEL (`claude_code.api_request`) + JSONL `~/.claude/projects` (backfill) | ✅ | USD catálogo (estimado local) | `OTEL_RESOURCE_ATTRIBUTES` |
| Copilot CLI | OTEL file exporter + `~/.copilot/session-store.db` | ✅ | `nano_aiu` (créditos reales) | `OTEL_RESOURCE_ATTRIBUTES` |
| Copilot VS Code | OTEL (`github.copilot.chat.otel.*`) | ✅ | ❌ (calcular) | `OTEL_RESOURCE_ATTRIBUTES` |
| Kiro CLI/IDE | créditos por prompt, `/usage`, `~/.kiro/sessions/cli/*.json` (no verificado) | ❌ | créditos | hooks |
| opencode v2 (`@opencode/cli` 2.4.x) | `opencode.db` (SQLite) + eventos `session.step.ended` + plugin | ✅ | USD (¡0 $ en LiteLLM si no hay precio!) | plugin `model.request` → `x-litellm-tags` |
| LiteLLM (vía opencode) | cabeceras `x-litellm-response-cost` | ✅ | USD exacto | `x-litellm-tags` |

## Riesgos y dependencias externas

1. ~~GitHub App requiere aprobación de admin~~ → resuelto (D28).
2. **Managed settings** corporativos: desconocido → D30.
3. **Formatos locales no documentados** (JSONL Claude Code, `session-store.db`, `opencode.db`) pueden cambiar → parsers versionados + tests con fixtures.
4. **Coste LiteLLM vía opencode** puede venir a 0 $ → fallback D29 (models.dev `tensorx`). Riesgo menor: el alias de modelo en LiteLLM puede no coincidir con el id de TensorX → mapeo alias→modelo confirmable en la SPA.
5. ~~Redmine REST API~~ → habilitada; acceso con clave personal (D18).
6. **Kiro** (fase 2): solo créditos, precio catálogo será estimado.

## Recorridos por perfil

### PM (ej. Lucía: Windows, Claude Code + Copilot VS Code, sin repos)

| # | Tema | Decisión |
|---|---|---|
| D31 | Onboarding | `irm … \| iex` + `forge setup` (Bubble Tea): login Keycloak en navegador → detección de harnesses → activar telemetría → carpeta raíz de trabajo → backfill del mes con resumen "N auto-asignadas / M a bandeja". |
| D32 | Bandeja | Agrupada **por carpeta** (no por sesión), con sugerencia (match nombre carpeta ↔ catálogo + tareas Redmine asignadas) y "Recordar esta carpeta" marcado por defecto. Botón "Aceptar todas las sugerencias". |
| D33 | Aviso en harness | **Statusline** en Claude Code (`◆ Cliente › Proyecto › #tarea · hoy X €` / `◇ sin asignar · forge assign`), **toast** en opencode. VS Code sin aviso en MVP. Si el usuario ya tiene statusline propia, Forge la **envuelve**, no la sustituye. `forge assign` abre selector Bubble Tea con búsqueda difusa. |
| D34 | Horas Redmine | **Ventanas de actividad** por tarea/día (hueco >30 min corta), redondeo 0,25 h, vista semanal editable, aviso si se supera la jornada con lo ya imputado; el usuario confirma y se envía con su API key. Es una pista, no un cronómetro. |
| D35 | Nivel de asignación | **Proyecto obligatorio, tarea opcional** (sugerida, 1 clic). |
| D36 | Home | Consumo de mis planes (vs incluido + previsión) · mi gasto por proyecto (3 valoraciones a un clic) · pendientes (bandeja, horas sin confirmar, días para cierre) · proyectos que gestiono (gasto IA del equipo vs horas). |

### QA (ej. Marta: macOS, opencode v2 + Copilot CLI, trabaja sobre PRs ajenas)

| # | Tema | Decisión |
|---|---|---|
| D37 | Coste en PR | Comentario con **total + desglose por rol/persona** (Desarrollo / QA / Revisión), harness, mix de modelos, nº sesiones, tarea. Rol inferido: autor de la PR = desarrollo; resto según rol de la persona en Forge. |
| D38 | Euros en PR | Repos **internos** → se muestran € sin restricción. |
| D39 | Patrones de catálogo | Tres patrones: 1 repo→1 proyecto→1 cliente (volkswagen-picking) · N repos→1 cliente (XXX) · **producto** N repos→N clientes (Osiris). Precedencia de reglas: **tarea > carpeta/subruta > repo**. |
| D40 | Producto (Osiris) | **La tarea manda**: sesión ligada a tarea de un cliente → 100 % ese cliente. Sin tarea de cliente → trabajo de producto **repartido** por clave configurable (igual o %) entre sus clientes, con vigencia por fecha. |
| D41 | Redmine en productos | Osiris = **proyecto Redmine por cliente** que comparten producto → el proyecto Redmine de la tarea revela el cliente. Producto en Forge = agrupa varios proyectos Redmine + sus repos. |

### Dev multi-máquina (ej. Pepe: Windows opencode v2 + WSL2 Claude Code + VS Code Copilot + Mac en casa)

| # | Tema | Decisión |
|---|---|---|
| D42 | Dispositivos | Cada máquina/distro WSL es un dispositivo vinculado a la persona; vista unificada en SPA. |
| D43 | Sesión multi-tarea | La atribución se hace **por llamada al modelo** según la rama/cwd activa en ese momento (no por sesión completa). |
| D44 | Uso no facturable | Todo uso se registra (es gasto de empresa); lo no facturable va a **proyectos internos** (Formación, I+D, Interno). Sin modo pausa/oculto. |
| D45 | TUI | `forge inbox` en Bubble Tea con atajos (aceptar, asignar, crear regla, saltar); mismo backend que la SPA. |
| D46 | Modelo de trabajo | **Issue GitHub = unidad de trabajo** (granular); **tarea Redmine = saco de imputación** (genérico, p.ej. "UI/UX"). Cadena: rama → issue GH → tarea Redmine → proyecto → cliente. |
| D47 | Rama → issue | Ramas creadas desde la issue (botón GitHub "Create a branch", `gh issue develop`, o `forge branch`) → **vínculo oficial GitHub** (linked branches, vía API). Fallback: número inicial en el nombre (`56-…`). PR ↔ issue por `Closes #56`. Sin prefijos `rm-`/`gh-`. |
| D48 | Issue → Redmine | **Campo "Redmine" en GitHub Projects**, rellenado al crear/triagear la issue. **Single-select sincronizado por Forge** con las tareas Redmine abiertas del proyecto (verificado: mutación GraphQL `updateProjectV2Field` con `singleSelectOptions` en github.com; **sobrescribe la lista completa** → Forge lee opciones actuales y reenvía todas **con su `id`** para no borrar valores ya asignados; tareas cerradas se renombran "(cerrada)" en vez de eliminarse). GitHub App con permiso de organización *Projects: read & write*. Issue sin campo → sesiones imputan a proyecto vía regla de repo + aviso en bandeja. Hoy esa relación no existe en ningún sitio: es práctica nueva. |

> Nota: D11 descartó labels/Projects *para mapear cliente/proyecto*; D48 usa Projects solo para issue → tarea Redmine.

### Manager

| # | Tema | Decisión |
|---|---|---|
| D49 | Informe cliente | Importe principal = **coste real** para Hiberus (asiento prorrateado + extra, según planes D26); **catálogo** como referencia. Desglose proyecto → tarea Redmine → issue/PR → modelo, horas Redmine y €/h IA. Export PDF y Excel. |
| D50 | Cierre mensual | **Checklist + recordatorios**: desde el día 25 banner en SPA y aviso en statusline/CLI ("N pendientes · cierre en X días"); checklist por persona (bandeja vacía, horas confirmadas); el manager cierra; lo no asignado queda visible como "Sin imputar". Sin email ni Teams en MVP. |
| D51 | Dimensionar planes | **Datos + sugerencias explicadas** (tendencia 3 meses, uso vs incluido, coste simulado del mismo uso en otro plan/harness). Siempre informativo, nunca automático. |
