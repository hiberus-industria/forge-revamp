# Forge — Registro de decisiones (grilling de requisitos)

> Equipo Industria 5.0 (Hiberus), 7 personas: PMs, QAs, developers, managers.
> Objetivo: observabilidad del gasto IA por harness y su imputación a cliente/proyecto/tarea, sin APIs administrativas de los vendors.

## Contexto confirmado

| Herramienta | Modelo de cobro | Notas |
|---|---|---|
| GitHub Copilot | **Licencia**: asiento con cuota incluida del mismo importe (p. ej. 19 $ → 1.900 AI Credits; 1 crédito = 0,01 $); a otras personas se les puede dar más cuota; límite de uso fijado en la herramienta corporativa | Completions gratis. **→ D74** |
| Kiro Pro+ | 2.000 créditos/mes (40 $), extra 0,04 $/crédito | No expone tokens → precio catálogo solo **estimado**. |
| Claude Enterprise | **Licencia**: asiento (hoy 0, puede cambiar) sin cuota incluida + uso a tarifa API, con límite de uso | Coste catálogo ≈ coste real (salvo descuento contractual). **→ D74** |
| LiteLLM corporativo → TensorX | **Cuota**: pago por token | Se usa **vía opencode v2**. Etiquetable con `x-litellm-tags`. |

Harnesses: opencode v2, Copilot CLI, Claude Code CLI, Kiro CLI, VS Code (Copilot). SO: macOS, Linux, Windows, WSL2; un perfil puede usar varias máquinas.

## Decisiones

| # | Tema | Decisión |
|---|---|---|
| D1 | Catálogo cliente/proyecto | **Propio en la tool**, mapeado a Redmine y GitHub. |
| D2 | Granularidad | Cliente → proyecto → tarea Redmine → issue/PR GitHub, **siempre que sea posible** (niveles opcionales). |
| D3 | Valoración | Triple: unidades del plan (créditos/tokens), € equivalentes en el plan (+ exceso si aplica y está permitido), y **precio catálogo** del proveedor del modelo vía API. Incluir coste de asiento prorrateado. Eventos guardados en unidades brutas; valoración separada con tarifas fechadas + tipo de cambio. **→ Cifras de coste: D61.** |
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
| D14 | Multi-máquina | `forge login` con device flow de Keycloak; cada máquina (incl. cada distro WSL2) es un dispositivo vinculado a la persona. Daemon user-space: LaunchAgent (macOS), `systemd --user` (Linux/WSL), tarea programada de usuario (Windows). **→ Windows: clave `Run` de usuario con supervisor; WSL bajo demanda (08-cli, D64).** |
| D15 | Fuente de precios | **models.dev** principal (MIT), LiteLLM JSON como fallback; snapshot diario en Postgres para valoración fechada. Curado manual solo: multiplicadores Kiro, tarifas/límites de plan por persona. |

| D16 | Superficies | **Solo los harnesses listados** (PMs/QAs incluidos). Sin claude.ai web/desktop ni Copilot web. |
| D17 | Coste en PR | **GitHub App** (⚠️ requiere aprobación de admin de la org GitHub de Hiberus → dependencia externa; plan B: Action reutilizable contra el mismo endpoint). **→ Resuelto por D28.** |
| D18 | Redmine auth | **Clave de acceso a la API personal** de cada usuario (Redmine › *Mi cuenta* › *Clave de acceso a la API*), enviada en cabecera `X-Redmine-API-Key` y cifrada en Postgres. Forge actúa **como el propio usuario** con sus permisos (ve sus proyectos, imputa con su permiso *Imputar tiempo*). Sin cuenta de administración ni `X-Redmine-Switch-User`. REST API ya habilitada en la instancia ✅. |
| D19 | MVP harnesses | Claude Code, opencode v2 + LiteLLM, Copilot (CLI + VS Code). **Kiro → fase 2.** |

| D20 | Dashboards MVP | Las 4 decisiones: **dimensionar planes**, **rentabilidad de proyecto** (coste IA vs horas Redmine), **eficiencia de modelos/harness**, **informe mensual por cliente** para repercutir. |
| D21 | Cierre | **Cierre mensual**: imputaciones y valoración congeladas; reapertura solo manager. |
| D22 | Flujo PM | **Carpeta por cliente/proyecto**: la primera asignación en bandeja crea regla carpeta→proyecto y no vuelve a preguntar. **→ Sustituida por D62.** |
| D23 | Catálogo | Pre-rellenado desde **proyectos Redmine** del usuario; managers/PMs completan cliente y gobiernan el catálogo; cualquiera crea reglas de mapeo personales desde la bandeja. **→ Permisos: D63.** |

| D24 | Stack | CLI/daemon en **Go** (binario estático por SO; `curl \| bash` y `irm \| iex`), con **Bubble Tea** (Charm) donde aporte UX/microinteracciones "wow" (login, bandeja en terminal, estado). Backend + SPA en **TypeScript**; Postgres; Keycloak OIDC. |
| D25 | Backfill | Al instalar, importar desde el **día 1 del mes en curso**; entra en bandeja. **→ Lo no imputado aparece en "Mi día" (D62).** |
| D26 | Planes | **Forge gestiona planes de forma explícita** (sin inferencia): plantillas por plan (precio asiento, créditos incluidos, precio extra) + **asignación por persona con fecha de vigencia y overrides** (p.ej. límite Copilot superior). Edición cómoda en SPA por manager. Se asume duplicidad con la tool corporativa (7 personas, coste bajo). **→ Sin overrides por persona (D77); plantillas y meses completos (D74).** |
| D27 | Despliegue | **Todo el equipo (7) desde el día 1**, sin piloto. Implica: instalador y bandeja muy pulidos antes del lanzamiento. **→ Despliegue al terminar F2 (D69).** |

| D28 | Org GitHub | **La org la gestiona el área** → GitHub App sin dependencia externa. |
| D29 | LiteLLM | **Sin integración directa** (ni cabeceras, ni tags, ni endpoints): solo el coste/tokens que exponga el harness (opencode v2). Si opencode reporta 0 $ (proveedor custom sin precio), Forge valora tokens × precio del proveedor `tensorx` de **models.dev** (sin tabla manual). |
| D30 | Managed settings | Situación desconocida → **diseñar para el peor caso**: lectura de ficheros locales como fuente garantizada, OTEL como mejora; `forge doctor` detecta si la config de telemetría está siendo pisada. **→ Confirmado (2026-12-06): IT no impone configuración en VS Code; se mantienen las comprobaciones de `doctor` por si algo se desconfigura.** |

### Defaults asumidos (sin pregunta; revisar si no encajan)

- Tipo de cambio USD→EUR diario (BCE), guardado por fecha y congelado en el cierre.
- Evento sin proyecto resoluble → "Mi día" (D62); categorías internas no facturables en catálogo (D78).
- Daemon con cola local persistente (offline-first): si no hay red, encola y reenvía.
- Identificadores de sesión del harness como clave de deduplicación (re-imports idempotentes).
- Rutas/carpetas se envían normalizadas (hash opcional de path) — solo metadatos (D4).

## Hallazgos técnicos por harness (histórico del grilling inicial)

> **Desfasado**: la fuente vigente es `architecture/04-acl.md`. Se corrigen aquí solo las celdas que inducían a error (OTEL descartado como fuente, ADR-02; etiquetas LiteLLM descartadas, D29).

| Harness | Fuente principal | Tokens | Coste | Etiqueta proyecto |
|---|---|---|---|---|
| Claude Code | JSONL `~/.claude/projects` (+ subagentes) | ✅ | se calcula (tokens × precio) | carpeta/rama del JSONL |
| Copilot CLI | `~/.copilot/session-store.db` | ✅ | `nano_aiu` (créditos reales) | carpeta/rama de la sesión |
| Copilot VS Code | OTEL file exporter (`github.copilot.chat.otel.*`) | ✅ | ✅ nano AIU exacto | carpeta vía `chatSessions` |
| Kiro CLI/IDE | créditos por prompt, `/usage`, `~/.kiro/sessions/cli/*.json` (no verificado) | ❌ | créditos | hooks |
| opencode v2 (`@opencode/cli` 2.4.x) | `opencode.db` (SQLite) + eventos `session.step.ended` + plugin | ✅ | USD (¡0 $ en LiteLLM si no hay precio!) | carpeta de la sesión |
| LiteLLM (vía opencode) | coste que guarda opencode | ✅ | USD (o 0 → D29) | — |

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
| D31 | Onboarding | `irm … \| iex` + `forge setup` (Bubble Tea): login Keycloak en navegador → detección de harnesses → activar telemetría → carpeta raíz de trabajo → backfill del mes con resumen "N auto-asignadas / M a bandeja". **→ Ajustada por D62** (sin paso de raíz de trabajo: se crean las carpetas de trabajo). |
| D32 | Bandeja | Agrupada **por carpeta** (no por sesión), con sugerencia (match nombre carpeta ↔ catálogo + tareas Redmine asignadas) y "Recordar esta carpeta" marcado por defecto. Botón "Aceptar todas las sugerencias". **→ Sustituida por D62** (no hay bandeja: "Mi día"). |
| D33 | Aviso en harness | **Statusline** en Claude Code (`◆ Cliente › Proyecto › #tarea · hoy X €` / `◇ sin proyecto · forge timesheet` / `◇ ayer sin confirmar · forge timesheet`, D62), **toast** en opencode. VS Code sin aviso en MVP. Si el usuario ya tiene statusline propia, Forge la **envuelve**, no la sustituye. `forge assign` abre selector Bubble Tea con búsqueda difusa. |
| D34 | Horas Redmine | **Ventanas de actividad** por tarea/día (hueco >30 min corta), redondeo 0,25 h, vista semanal editable, aviso si se supera la jornada con lo ya imputado; el usuario confirma y se envía con su API key. Es una pista, no un cronómetro. **→ Ajustada por D62** (horas por día, confirmadas en "Mi día"). |
| D35 | Nivel de asignación | **Proyecto obligatorio, tarea opcional** (sugerida, 1 clic). |
| D36 | Home | Consumo de mis planes (vs incluido + previsión) · mi gasto por proyecto (3 valoraciones a un clic) · pendientes (bandeja, horas sin confirmar, días para cierre) · proyectos que gestiono (gasto IA del equipo vs horas). **→ "Proyectos que gestiono" = todos los proyectos para managers (D63).** |

### QA (ej. Marta: macOS, opencode v2 + Copilot CLI, trabaja sobre PRs ajenas)

| # | Tema | Decisión |
|---|---|---|
| D37 | Coste en PR | Comentario con **total + desglose por rol** (Desarrollo / QA / Revisión; sin nombres, D59), harness, mix de modelos, nº sesiones, tarea. Rol inferido: autor de la PR = desarrollo; resto según rol de la persona en Forge. |
| D38 | Euros en PR | Repos **internos** → se muestran € sin restricción. |
| D39 | Patrones de catálogo | Tres patrones: 1 repo→1 proyecto→1 cliente (volkswagen-picking) · N repos→1 cliente (XXX) · **producto** N repos→N clientes (Osiris). Precedencia de reglas: **tarea > carpeta/subruta > repo**. |
| D40 | Producto (Osiris) | **La tarea manda**: sesión ligada a tarea de un cliente → 100 % ese cliente. Sin tarea de cliente → trabajo de producto **repartido** por clave configurable (igual o %) entre sus clientes, con vigencia por fecha. |
| D41 | Redmine en productos | Osiris = **proyecto Redmine por cliente** que comparten producto → el proyecto Redmine de la tarea revela el cliente. Producto en Forge = agrupa varios proyectos Redmine + sus repos. |

### Dev multi-máquina (ej. Pepe: Windows opencode v2 + WSL2 Claude Code + VS Code Copilot + Mac en casa)

| # | Tema | Decisión |
|---|---|---|
| D42 | Dispositivos | Cada máquina/distro WSL es un dispositivo vinculado a la persona; vista unificada en SPA. |
| D43 | Sesión multi-tarea | La atribución se hace **por llamada al modelo** según la rama/cwd activa en ese momento (no por sesión completa). |
| D44 | Uso no facturable | Todo uso se registra (es gasto de empresa); lo no facturable va a **proyectos internos** (Formación, I+D, Interno). Sin modo pausa/oculto. **→ Lista de proyectos internos: D78.** |
| D45 | TUI | `forge inbox` en Bubble Tea con atajos (aceptar, asignar, crear regla, saltar); mismo backend que la SPA. **→ Sustituida por D62** (`forge timesheet`). |
| D46 | Modelo de trabajo | **Issue GitHub = unidad de trabajo** (granular); **tarea Redmine = saco de imputación** (genérico, p.ej. "UI/UX"). Cadena: rama → issue GH → tarea Redmine → proyecto → cliente. |
| D47 | Rama → issue | Ramas creadas desde la issue (botón GitHub "Create a branch", `gh issue develop`, o `forge branch`) → **vínculo oficial GitHub** (linked branches, vía API). Fallback: número inicial en el nombre (`56-…`). PR ↔ issue por `Closes #56`. Sin prefijos `rm-`/`gh-`. |
| D48 | Issue → Redmine | **Campo "Redmine" en GitHub Projects**, rellenado al crear/triagear la issue. **Single-select sincronizado por Forge** con las tareas Redmine abiertas del proyecto (verificado: mutación GraphQL `updateProjectV2Field` con `singleSelectOptions` en github.com; **sobrescribe la lista completa** → Forge lee opciones actuales y reenvía todas **con su `id`** para no borrar valores ya asignados; tareas cerradas se renombran "(cerrada)" en vez de eliminarse). GitHub App con permiso de organización *Projects: read & write*. Issue sin campo → sesiones imputan a proyecto vía regla de repo + aviso en bandeja. Hoy esa relación no existe en ningún sitio: es práctica nueva. **→ Sustituida por D67** (campo numérico con el id de la tarea; sin sincronizar opciones). |

> Nota: D11 descartó labels/Projects *para mapear cliente/proyecto*; D48 usa Projects solo para issue → tarea Redmine.

### Manager

| # | Tema | Decisión |
|---|---|---|
| D49 | Informe cliente | Importe principal = **coste** de los usos para Hiberus (créditos/tokens a precio del plan, incluido el extra; ver D61); **catálogo** como referencia. Desglose proyecto → tarea Redmine → issue/PR → modelo, horas Redmine y €/h IA. Export PDF y Excel. **→ Coste: D61; PDF = vista imprimible (D69).** |
| D50 | Cierre mensual | **Checklist + recordatorios**: desde el día 25 banner en SPA y aviso en statusline/CLI ("N pendientes · cierre en X días"); checklist por persona (bandeja vacía, horas confirmadas); el manager cierra; lo no asignado queda visible como "Sin imputar". Sin email ni Teams en MVP. **→ Ajustada por D62** (checklist = días confirmados). |
| D51 | Dimensionar planes | **Datos + sugerencias explicadas** (tendencia 3 meses, uso vs incluido, coste simulado del mismo uso en otro plan/harness). Siempre informativo, nunca automático. |

## Revisión de diseño (2026-12)

Revisión de la documentación antes de P0.1. Las decisiones de esta sección **prevalecen** sobre las anteriores con las que choquen.

| # | Tema | Decisión |
|---|---|---|
| D52 | Horas Redmine del proyecto | Rentabilidad, €/h IA e informe cliente usan las **horas de todo el proyecto**, no solo las exportadas desde Forge. El job `catalog.syncRedmine` lee `time_entries?project_id=…` con la clave de **cualquier miembro** del proyecto que la tenga configurada (permiso Redmine *Ver tiempo dedicado*) y guarda cada entrada por su id de Redmine (idempotente). Si ningún miembro tiene clave: "horas no disponibles", nunca una cifra parcial. ✅ Verificado en la instancia (2026-12-06): la clave de un miembro devuelve las imputaciones de todos. |
| D53 | Exceso por persona | Los límites de gasto (en €, p. ej. Pepe: 100 € = asiento + variable) los fija otra área en la herramienta corporativa y **se aplican allí**: nadie puede superarlos. Por eso **Forge no los registra ni los gestiona**. El exceso es simplemente lo que cada persona gasta **por encima de los créditos incluidos en su plan** (3.900 en Copilot), y se factura al área. Se calcula **por persona** (desaparece `pool_scope = org`). Validación mensual: el extra que calcula Forge por persona frente al gasto por persona que muestra la herramienta corporativa. (El "límite Copilot superior" de D26 se refiere a este límite, que no se modela en Forge.) **→ Cuota incluida según plantilla (D74, D77).** |
| D54 | Reparto del exceso | El exceso se calcula **por persona-suscripción-mes** (no consumo a consumo en orden de fecha): `O = max(0, U − I)` y cada consumo carga `unidades × O / U`. No depende del orden de llegada; cualquier consumo nuevo de un mes abierto recalcula ese persona-mes completo (job con debounce). |
| D55 | Ingesta tardía | Los consumos que llegan para un **mes cerrado** se imputan y valoran con normalidad, pero **no tocan su snapshot**. En el siguiente cierre aparece una línea **"Ajustes de meses anteriores"** = (mes cerrado recalculado con los tardíos) − (snapshot), por proyecto. Reabrir sigue siendo posible. El checklist de cierre avisa de dispositivos sin conexión desde antes de fin de mes. |
| D56 | Corrección de recolectores | El contrato lleva `parserRev` (entero por recolector, se sube al cambiar la lógica de traducción). Mismo `eventId` con `parserRev` **mayor** y mes abierto → se **sustituyen las medidas** (auditado) y se recalculan imputación y valoración; igual o menor → no-op. `forge resync --tool X --since DATE` reinicia el cursor y vuelve a leer mientras el harness conserve los datos. Corregir una **medida** no contradice "no sobrescribir eventos para corregir precios". |
| D57 | Lectura fiable por harness | Verificado con datos reales y con ccusage: Claude Code escribe cada respuesta **ya terminada** (todas sus líneas llevan el recuento final), así que basta con ignorar la última línea si no acaba en salto de línea; no hace falta retener llamadas. Correcciones: leer también `<session>/subagents/agent-*.jsonl`; `eventId` por `message.id` **sin `sessionId`** (Claude Code copia respuestas entre transcripts: forks de subagente, `/btw`, resume); descartar `<synthetic>`; llevar `usage.speed` (el *fast mode* se factura más caro). Resto de harnesses en `04-acl.md`. |
| D58 | Uso sin coste para Hiberus | **Forge no lo registra.** Canales que paga Hiberus (lista cerrada, confirmada 2026-12-06): Claude Code → Claude Enterprise; Claude Code vía proxy de Copilot (agente Claude de VS Code) → Copilot; Copilot CLI y Copilot en VS Code → Copilot; opencode + `litellm` → LiteLLM/TensorX; opencode + `github-copilot` → Copilot. Cualquier otro (p. ej. `opencode-go` o `zai-coding-plan`, planes personales) se descarta. El CLI recibe del servidor la lista de canales (`herramienta + proveedor`) que paga Hiberus y **descarta en local** los demás (claves personales, planes personales, modelos gratuitos), enviando solo un **contador** por canal descartado en el heartbeat (sin datos de uso), para que el manager vea si falta mapear alguno; si lo mapea, `forge resync` recupera lo que el harness aún conserve. Modelos sin precio de catálogo (p. ej. exclusivos de Copilot): estado de alias `no_catalog`, catálogo "n/d", **no bloquean el cierre**. |
| D59 | Privacidad en PR y explicación | El comentario de coste en la PR desglosa por **rol y herramienta, sin nombres** (D10 se mantiene: el detalle por persona solo lo ven managers dentro de Forge). La SPA incluye **Ajustes › Privacidad**: qué se recoge, para qué, qué no, quién ve qué y un ejemplo de evento. Sin trámite legal adicional: cada persona instala Forge conscientemente. |
| D60 | Doble conteo | Investigado en código de VS Code y datos locales: una llamada puede aparecer en dos fuentes. **Una fuente manda por caso**: Copilot CLI (también lanzado desde VS Code o su terminal) → `session-store.db`, y se descartan sus spans OTEL; Copilot Chat de VS Code → fichero OTEL del extension host (el pipeline del Agent Host **no se activa**); agente Claude de VS Code → transcript de Claude Code (`entrypoint = sdk-ts`): **sin `requestId`** va por el proxy de Copilot → canal Copilot (unidades calculadas); con `requestId` → Claude Enterprise. Comprobado con prueba real (2026-12-06); los logs del OTEL de VS Code repiten tokens y se ignoran; las llamadas auxiliares a coste 0 se descartan. Detalle en `04-acl.md` § Doble conteo. |
| D61 | Asiento y coste | En Copilot (y Kiro) el asiento **es uso prepagado** (39 $ = 3.900 créditos). **Coste de un uso** = unidades × precio del plan (Copilot: créditos × 0,01 $, incluidos o extra; Claude Ent/LiteLLM: coste medido). Es la **única cifra de coste**: statusline, bandeja, PR, dashboards e informe cliente. El asiento **no se reparte** entre proyectos: lo que no se usa (**asiento sin consumir**; en Claude Enterprise el asiento entero, que no incluye uso) es **coste del área**, imputado al proyecto interno "Licencias", fuera de informes de cliente y visible en Dimensionar planes. Cuadre: Σ coste de usos + Σ asiento sin consumir = Σ pagado. Sustituye "valor en plan" y "coste real" (D3, D49). |
| D62 | Imputación sin fricción | **Rework del flujo para perfiles sin repos (PM) y para todos.** (1) **Carpeta de trabajo obligatoria** para el trabajo sin repo: `~/forge/projects/<client>/<project>/` (dos niveles; raíz fija `~/forge` en el home). `forge setup`/`forge folders` las crean; el catálogo da a cada cliente/proyecto su nombre de carpeta; el CLI envía la ruta como `@forge/projects/…` → el proyecto sale de la carpeta, automático. **A los devs no se les obliga**: sus repos van por rama → issue → tarea y reglas de repo. (2) **"Mi día"** sustituye a la bandeja y a "Mis horas": cada día, por proyecto, horas sugeridas + coste + tarea (sugerida); lo que no se imputó solo aparece como "Sin proyecto" (carpeta nueva → se pregunta una vez; repo sin regla → crea regla de repo; fuera de todo → asignación manual de esos usos, opción "siempre esta carpeta"). **Confirmar día** fija tareas y horas y las envía a Redmine. **Diario**, porque semanal se olvida. Recordatorio en statusline/toast/SPA si ayer quedó sin confirmar. (3) Desaparecen para el usuario: bandeja, "Recordar", "Saltar", reglas visibles y raíz de trabajo. (4) La tarea de los PM sale de la confirmación diaria, no de la carpeta. (5) Cierre: checklist = días con actividad confirmados. Sustituye D22, D32, D45; ajusta D31, D33, D34, D50. |
| D63 | Permisos | Los permisos los da **solo Keycloak**: `forge-user` y `forge-manager`. El rol funcional de Forge (pm/qa/dev/manager) solo sirve para el desglose por rol de la PR. **Todo manager gestiona todos los proyectos** (catálogo, reglas de repo, planes, cierre) y ve el detalle por persona; no hay relación responsable↔proyecto. Un PM que deba editar el catálogo necesita `forge-manager` (y verá también el detalle por persona). "Proyectos que gestiono" (D36) = todos los proyectos, para managers. |
| D64 | Distribución sin IT | **Sin firma de código ni trámites con IT.** Se evita cada punto que miran el SO y el antivirus: macOS instala por `curl` (no marca cuarentena → Gatekeeper no interviene; firma *ad-hoc* del linker de Go en arm64) y guarda credenciales en fichero `0600` (no llavero, que pediría permiso tras cada actualización); Windows instala por PowerShell en `%LOCALAPPDATA%\Programs\forge` con entrada en "Aplicaciones instaladas", recurso de versión, nombre claro en `Run`, sin UPX ni PowerShell ofuscado, credenciales con DPAPI. Daemon autorrecuperable (supervisor en Windows, `KeepAlive`/`Restart` en macOS/Linux, `--ensure` desde cualquier comando). **Verificación obligatoria** en equipos de Hiberus con el antivirus activo antes del despliegue; falso positivo → portal de muestras de Microsoft. Plan B solo si persiste: firma de código. |
| D65 | Centro Forge | `~/forge` (Windows `%USERPROFILE%\forge`) es el **centro de Forge en el equipo**, fijo y visible: `projects/` (carpetas de trabajo, D62), `telemetry/` (ficheros que escriben los harnesses para Forge, p. ej. VS Code), `logs/`, `state/` (interno), `config.toml`, `README.md`. Lo nuevo se añade como carpeta de primer nivel. Binarios fuera (ubicación estándar del SO). El fichero de telemetría de VS Code se trunca tras consumirlo. En WSL, `~/forge/projects` enlaza a la carpeta de Windows si existe. |
| D66 | Contexto git | **Rama en el momento de cada llamada** desde el reflog local de git (`gitctx.branchAt`), para harnesses que no la guardan por llamada (opencode, Copilot CLI); sustituye la regla de 15 min. **Alias SSH** del remoto resueltos con `ssh -G`. |
| D67 | Issue → tarea Redmine | Sustituye el single-select de D48: campo **numérico "Redmine"** en los GitHub Projects (convención de nombre en todos) donde se escribe el **id de la tarea Redmine**. Forge solo lo lee y lo valida (existe, abierta, proyecto dado de alta); si no vale, aviso en "Mi día" y en salud. Sin sincronizar opciones ni configurar qué Project usa cada proyecto. Permiso de la App: Projects **read**. |
| D68 | Catálogo antes del despliegue | La **lectura de Redmine** (proyectos, tareas, miembros, horas del proyecto) y la clave personal se adelantan a F2: el catálogo llega prerrellenado (el manager solo asigna cliente y nombre de carpeta) y "Mi día" envía horas a Redmine desde el primer día. Las **reglas de repo creadas desde "Mi día" son personales**; el manager las promueve a globales. Nuevos datos: jornada por persona (`daily_hours`, por defecto 8), tarea por defecto por proyecto, actividad Redmine por defecto por proyecto. |
| D69 | Plan de fases | **3 fases, 15 paquetes** de una sesión: F1 recolección (uso interno), F2 valoración e imputación (→ despliegue a los 7), F3 GitHub, dashboards y cierre (paquetes independientes). Dos pistas paralelas tras P1.2. Fuera del MVP: TUI de "Mi día" (`forge timesheet` muestra resumen y abre la web), `forge branch`, `/models`, PDF generado en servidor (vista imprimible + Excel), simulación en otra suscripción. Equipo dueño de Keycloak y Postgres: sin dependencias externas para P1.2. **→ 18 paquetes (D80).** |

## Revisión de diseño 2 (2026-12-06)

Segunda revisión antes de P1.1. Las decisiones de esta sección **prevalecen** sobre las anteriores con las que choquen.

| # | Tema | Decisión |
|---|---|---|
| D70 | Día confirmado | **Confirmar un día congela la imputación de sus usos**: ni reglas nuevas, ni el campo "Redmine" de una issue, ni la promoción de reglas los mueven. Solo **reabrir el día** (con el mes abierto) los recalcula; al reconfirmar, Forge corrige o borra en Redmine **solo sus propias entradas**. Los usos que llegan después de confirmar (dispositivo sin red) se imputan con normalidad y "Mi día" los señala ("N usos nuevos desde la confirmación"); las horas enviadas no cambian salvo que se reabra. La **asignación manual** de un uso concreto pasa a ser lo primero del algoritmo (gana a contexto activo y reglas). |
| D71 | Varias tareas por día | "Mi día" tiene **una línea por proyecto y tarea**. Los usos con tarea (issue → tarea Redmine) van a la línea de esa tarea; los usos sin tarea, a la línea "sin tarea" del proyecto, donde la persona elige tarea (sugerida). Al confirmar, las líneas con la misma tarea se funden: **una entrada de Redmine por proyecto-tarea-día**. |
| D72 | Horas sugeridas | Ventanas por **persona-día sin mirar el proyecto** (un hueco > 30 min corta). Duración de una ventana = último uso − primer uso **+ 15 min** (un uso aislado = 0,25 h). La duración de cada ventana se reparte entre las líneas **en proporción al nº de usos**; un uso de producto cuenta según su clave de reparto (D40). Redondeo por línea al 0,25 h más cercano, mínimo 0,25 h si hubo uso. El total del día no supera el tiempo real de actividad (salvo redondeo) y el trabajo de producto llega a Redmine repartido entre los proyectos cliente. |
| D73 | Uso fuera de Forge | El consumo de Copilot en github.com (chat web, revisión de PRs, coding agent) gasta la misma cuota pero Forge no lo ve: **se acepta** (hoy nadie del equipo lo usa). Si alguien lo usa, su exceso sale más bajo y su asiento sin consumir más alto, y aparece como diferencia en la validación mensual (D53). |
| D74 | Planes como la herramienta corporativa | Dos tipos, como en la herramienta corporativa: **licencia** (asiento fijo + cuota incluida + límite de uso) y **cuota** (pago por uso). Copilot: asiento 19 $ con **cuota incluida del mismo importe** (1.900 créditos; el asiento es uso prepagado, D61); quien tenga más cuota usa otra plantilla (D77). Claude Enterprise: asiento **0 hoy** (editable con vigencia si cambia), sin cuota incluida, uso a tarifa API. LiteLLM/TensorX: cuota. El límite de uso no se modela (D53). **Sin prorrateo**: las asignaciones van por **meses completos** (asiento y cuota enteros el mes de alta y el de baja); así el cuadre (D61) se cumple siempre. |
| D75 | Coste de una PR | Cuentan los usos de sus issues de cierre y los usos en su rama head **desde la creación de la rama** (o de la PR si no se conoce) **hasta el merge o cierre**. Las ramas de larga vida (`main`, `master`, `develop`, `release/*` y la rama por defecto del repo) **nunca** aportan uso por rama. |
| D76 | Remote-SSH | **Fuera del MVP.** El uso de Copilot en VS Code conectado por SSH se ejecuta en el servidor remoto y no se recoge; `forge doctor` avisa si detecta workspaces `ssh-remote`. Remote-WSL sí se soporta (D14). |
| D77 | Sin excepciones por persona | Se eliminan `overage_allowed` y los overrides de la asignación: el exceso siempre es posible (los límites los aplica la herramienta corporativa) y una cuota distinta es **otra plantilla de plan** (p. ej. "Copilot 39": 39 $, 3.900 créditos). Sustituye los overrides de D26. |
| D78 | Proyectos internos | Cliente interno "Hiberus Industria 5.0" (carpeta `internal`) con **Interno** (`internal/general`), **Formación** (`internal/training`), **I+D** (`internal/rnd`) y **Preventa** (`internal/presales`); el manager puede añadir más. **Licencias** es de sistema: recibe el asiento sin consumir (D61), no tiene carpeta y no se puede elegir al imputar. |
| D79 | Privacidad en equipo pequeño | Se acepta que, en un equipo de 7, un rol de la PR ("QA") o un proyecto de una sola persona permita deducir quién es. Se explica en Ajustes › Privacidad. |
| D80 | Correcciones de la revisión 2 | Resueltas sin decisión de producto: Redmine (tareas abiertas y cerradas, **sin subproyectos** —no se usan—, miembros, usuario de la clave, reconciliación de entradas marcadas `[Forge]`); `persons.github_login` (de `gh` o pedido en `forge setup`) y `persons.redmine_user_id`; títulos de sesión opt-in (D4) **fuera del MVP**; Keycloak accesible desde internet ✅; paquetes reordenados y divididos (**18 paquetes**: P1.3, P2.3 y P2.4 en a/b; en F3, P3.1 antes que P3.2 y P3.3); el CLI se publica en el servidor sin depender de la GitHub App. |
