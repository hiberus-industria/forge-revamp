# Forge — Decisiones de producto

> Equipo Industria 5.0 (Hiberus), 7 personas: PMs, QAs, developers, managers.
> Objetivo: observabilidad del gasto IA por harness y su imputación a cliente/proyecto/tarea, sin APIs administrativas de los vendors, y que el equipo aprenda a trabajar mejor con IA: por cada issue, cuánto costó, cómo se trabajó y qué salió (D88).
>
> Cada decisión tiene un identificador estable (Dn) que se cita en el resto de la documentación. La numeración no es continua.

## Contexto

| Herramienta | Modelo de cobro | Notas |
|---|---|---|
| GitHub Copilot | Uso en **AI Credits** (1 crédito = 0,01 $). Asiento, cuota incluida y límites: herramienta corporativa, fuera de Forge (D81) | Completions gratis. |
| Kiro Pro+ | Uso en créditos | No expone tokens → tarifa API solo **estimada**. Fase posterior. |
| Claude Enterprise | Uso a tarifa API. Asiento y límites: herramienta corporativa, fuera de Forge (D81) | Tarifa API ≈ coste real (salvo descuento contractual). |
| LiteLLM corporativo → TensorX | Pago por token | Se usa **vía opencode v2**. |

Harnesses: opencode v2, Copilot CLI, Claude Code CLI, Kiro CLI, VS Code (Copilot). SO: macOS, Linux, Windows, WSL2; un perfil puede usar varias máquinas.

## Decisiones generales

| # | Tema | Decisión |
|---|---|---|
| D1 | Catálogo cliente/proyecto | **Propio en la tool**, mapeado a Redmine y GitHub. |
| D2 | Granularidad | Cliente → proyecto → **tarea Redmine (siempre)** → issue/PR GitHub (cuando exista). La tarea Redmine es el destino obligatorio de toda imputación (D85); la issue aporta el desglose dentro de la tarea. |
| D3 | Valoración | Triple: **unidades** de la suscripción (créditos o USD medidos), **coste** para Hiberus (D61) y **tarifa API** del proveedor del modelo. Eventos guardados en unidades brutas; valoración separada con tarifas fechadas + tipo de cambio. |
| D4 | Privacidad | Solo metadatos salen del equipo. Las fuentes locales de los harnesses mezclan metadatos y texto, así que los recolectores las leen con **lista blanca** de tipos de registro y campos: ningún texto (prompts, respuestas, argumentos o resultados de herramientas, código, comandos, mensajes de error) llega al contrato ni a los logs, y hay tests que lo comprueban. Resumen/título **opt-in** y sin coste IA extra (reutilizar títulos que ya genera el harness); fuera del MVP (D80). |
| D5 | Atribución | **Automática por rama** (rama → issue → tarea Redmine) + **«Horas»** para todo lo demás (D62, D85); contexto activo como override opcional. Sin reglas. |
| D6 | Instalación | CLI + daemon **sin permisos de admin**, instalación con un comando (`curl … \| bash`, equivalente PowerShell en Windows). |
| D7 | Redmine | **Leer** proyectos/tareas y **sugerir** entradas de horas que el usuario confirma. El coste IA vive en la tool. |
| D8 | Infra | Servidor Hetzner del área (Docker) + **PostgreSQL** + **Keycloak** centralizado. |
| D9 | Precios | Preferir **APIs públicas de precios** de modelos frente a tabla maestra manual; se cura a mano solo lo que no exista (D15). |
| D10 | Visibilidad | Cada persona ve su detalle; todos ven agregados por cliente/proyecto; managers ven todo, incluidas las comparaciones entre personas (D92). |
| D11 | GitHub | Enlazar sesiones ↔ issues/PRs (rama, `#123`) + **comentario de coste IA en cada PR**. Fuera: coding agent cloud y labels/Projects para mapear cliente/proyecto. |
| D12 | Teams | **Fuera del MVP.** |
| D13 | Presupuesto | **Solo informativo** (dashboards), sin presupuestos ni alertas. |
| D14 | Multi-máquina | `forge login` con device flow de Keycloak; cada máquina (incl. cada distro WSL2) es un dispositivo vinculado a la persona. Daemon user-space: LaunchAgent (macOS), `systemd --user` (Linux), clave `Run` de usuario con supervisor (Windows); en WSL se arranca bajo demanda (08-cli, D64). |
| D15 | Fuente de precios | **models.dev** principal (MIT), LiteLLM JSON como fallback; snapshot diario en Postgres para valoración fechada. Curado manual solo: precio por crédito de cada suscripción (D81) y multiplicadores Kiro. |
| D16 | Superficies | **Solo los harnesses listados** (PMs/QAs incluidos). Sin claude.ai web/desktop ni Copilot web. |
| D17 | Coste en PR | **GitHub App** de la organización (D28) que publica el coste en cada PR; plan B: Action reutilizable contra el mismo endpoint. |
| D18 | Redmine auth | **Clave de acceso a la API personal** de cada usuario (Redmine › *Mi cuenta* › *Clave de acceso a la API*), enviada en cabecera `X-Redmine-API-Key` y cifrada en Postgres. Forge actúa **como el propio usuario** con sus permisos (ve sus proyectos, imputa con su permiso *Imputar tiempo*). Sin cuenta de administración ni `X-Redmine-Switch-User`. REST API habilitada en la instancia ✅. |
| D19 | MVP harnesses | Claude Code, opencode v2 + LiteLLM, Copilot (CLI + VS Code). **Kiro → fase posterior.** |
| D20 | Dashboards MVP | Cuatro decisiones: **rentabilidad de proyecto** (coste IA vs horas Redmine, pantalla Proyectos), **eficiencia por unidad de trabajo** (coste, ciclo y resultado por issue; Issues, ficha de la issue y Equipo, D91), **informe mensual por cliente** para repercutir y **prácticas del equipo** (qué cambiar, en Equipo, D93). Pantallas y navegación: D95. |
| D21 | Cierre | **Cierre mensual**: imputaciones y valoración congeladas; reapertura solo manager. |
| D23 | Catálogo | Pre-rellenado desde **proyectos Redmine** del usuario; los managers completan cliente y gobiernan el catálogo (D63). Los clientes no vienen de Redmine (D86). |
| D86 | Clientes | Los clientes son **de Forge**: Redmine no interviene. Un manager los gestiona en la **primera pestaña del Catálogo** (Clientes): alta por nombre (único), renombrar y archivar. Solo se archiva un cliente sin proyectos; uno archivado no se puede elegir para un proyecto, pero sigue en informes y periodos cerrados. El cliente interno "Hiberus Industria 5.0" (D78) viene de seed y no se archiva. Al dar de alta un proyecto Redmine solo se elige entre clientes existentes. (2026-12-08) |
| D24 | Stack | CLI/daemon en **Go** (binario estático por SO; `curl \| bash` y `irm \| iex`), con **Bubble Tea** (Charm) donde aporte UX/microinteracciones "wow" (login, estado, asistente). Backend + SPA en **TypeScript**; Postgres; Keycloak OIDC. |
| D25 | Backfill | Al instalar, importar desde el **día 1 del mes en curso**; lo no imputado aparece en «Horas» (D62). |
| D27 | Despliegue | **Todo el equipo (7) a la vez**, sin piloto, al terminar F2 (D69). Implica: instalador y «Horas» muy pulidos antes del lanzamiento. |
| D28 | Org GitHub | **La org la gestiona el área** → GitHub App sin dependencia externa. |
| D29 | LiteLLM | **Sin integración directa** (ni cabeceras, ni tags, ni endpoints): solo el coste/tokens que exponga el harness (opencode v2). Si opencode reporta 0 $ (proveedor custom sin precio), Forge valora tokens × precio del proveedor `tensorx` de **models.dev** (sin tabla manual). |
| D30 | Managed settings | IT no impone configuración en VS Code (confirmado 2026-12-06). Fuente garantizada: ficheros locales; `forge doctor` comprueba que la config de telemetría sigue activa por si algo se desconfigura. |

### Defaults (revisar si no encajan)

- Tipo de cambio USD→EUR diario (BCE), guardado por fecha y congelado en el cierre.
- Evento sin tarea resoluble → «Horas» (D62); lo no facturable va a proyectos internos de Redmine (D78).
- Daemon con cola local persistente (offline-first): si no hay red, encola y reenvía.
- Identificadores de sesión del harness como clave de deduplicación (re-imports idempotentes).
- Rutas/carpetas se envían normalizadas (relativas al home, hash opcional) — solo metadatos (D4); sirven para agrupar lo pendiente en «Horas», no para imputar.

Los detalles técnicos de cada harness (fuentes, tokens, coste, contexto) están en `architecture/04-acl.md`.

## Riesgos y dependencias externas

1. **Formatos locales no documentados** (JSONL Claude Code, `session-store.db`, `opencode.db`) pueden cambiar → parsers versionados (`parserRev`, D56) + tests con fixtures.
2. **Coste LiteLLM vía opencode** puede venir a 0 $ → fallback D29 (models.dev `tensorx`). Riesgo menor: el alias de modelo en LiteLLM puede no coincidir con el id de TensorX → mapeo alias→modelo confirmable en la SPA.
3. **Managed settings** corporativos: hoy no se imponen; `forge doctor` detecta si eso cambia (D30).
4. **Antivirus corporativo** sin firma de código → verificación obligatoria antes del despliegue (D64).
5. **Kiro** (fase posterior): solo créditos, la tarifa API será estimada.

## Recorridos por perfil

### PM (ej. Lucía: Windows, Claude Code + Copilot VS Code, sin repos)

| # | Tema | Decisión |
|---|---|---|
| D31 | Onboarding | `irm … \| iex` + `forge setup` (Bubble Tea): login Keycloak en navegador → detección de harnesses → activar telemetría → clave Redmine → backfill del mes con resumen "N imputados solos / M sin tarea". |
| D33 | Aviso en harness | **Statusline** en Claude Code: el segmento de Forge va al final de la statusline del usuario (`◆ #4821 hoy 11,30 €` con la tarea resuelta, `◇ sin tarea`, `◇ ayer sin confirmar`; desde el día 25, el recordatorio de cierre, D50) y, desde el 70 % de contexto, `▲ contexto 78 %` (D91). **Toast** en opencode. VS Code sin aviso en MVP. Si el usuario ya tiene statusline propia, Forge la **envuelve**, no la sustituye. `forge use` abre selector Bubble Tea con búsqueda difusa. |
| D34 | Horas Redmine | Horas sugeridas **por día** a partir de ventanas de actividad (D72), redondeo 0,25 h, aviso si se supera la jornada (D84) con lo ya imputado; la persona confirma en «Horas» (D62) y se envían con su clave. Es una pista, no un cronómetro. |
| D35 | Nivel de asignación | **Tarea Redmine obligatoria, issue GitHub opcional** (D85). El proyecto y el cliente salen de la tarea. |
| D36 | Tu trabajo (inicio) | La pantalla de inicio es **Tu trabajo** (D95): la semana de la persona contada por sus issues. Cabecera con lo que dice la semana («Entregaste tres issues por 68,30 €…») y, si hay un día sin confirmar, la acción principal «Confirmar el jueves 17». Debajo, **sus issues** (entregadas y en curso) dibujadas en un calendario común, con las notas de la semana al margen (D91), y **su gasto del mes** (D82). Sin KPIs sueltos ni tabla de proyectos: el área está en Proyectos. |

### QA (ej. Marta: macOS, opencode v2 + Copilot CLI, trabaja sobre PRs ajenas)

| # | Tema | Decisión |
|---|---|---|
| D37 | Coste en PR | Comentario con el **total**, el **desglose por herramienta** (sin nombres, D59) y la **tarea Redmine**. Con al menos 10 issues entregadas del mismo tipo, una línea con lo normal de ese tipo (mediana de coste y días) y enlace a la ficha de la issue (D91). Modelos, sesiones y el resto del detalle están en la ficha, no en el comentario. |
| D38 | Euros en PR | Repos **internos** → se muestran € sin restricción. |
| D39 | Patrones de catálogo | Tres patrones reales: 1 repo→1 proyecto→1 cliente (volkswagen-picking) · N repos→1 cliente (XXX) · **producto** N repos→N clientes (Osiris). Ninguno necesita reglas: el destino sale siempre de la tarea Redmine (D85). |
| D40 | Producto (Osiris) | **Forge no reparte.** Cada imputación va a una tarea Redmine de un proyecto cliente. El trabajo de producto lo reparte **quien define la tarea**: crea las issues y las enlaza a tareas de uno u otro cliente según las horas disponibles. Si alguien decide llevarlo a un proyecto interno (p. ej. I+D por una arquitectura nueva), lo imputa a esa tarea. |
| D41 | Redmine en productos | Osiris = **proyecto Redmine por cliente** que comparten producto → el proyecto Redmine de la tarea revela el cliente. No hay "producto" en Forge. |

### Dev multi-máquina (ej. Pepe: Windows opencode v2 + WSL2 Claude Code + VS Code Copilot + Mac en casa)

| # | Tema | Decisión |
|---|---|---|
| D42 | Dispositivos | Cada máquina/distro WSL es un dispositivo vinculado a la persona; vista unificada en SPA. |
| D43 | Sesión multi-tarea | La atribución se hace **por llamada al modelo** según la rama/cwd activa en ese momento (no por sesión completa). |
| D44 | Uso no facturable | Todo uso se registra (es gasto de empresa); lo no facturable va a tareas de los **proyectos internos** de Redmine (D78). Sin modo pausa/oculto. |
| D46 | Modelo de trabajo | **Issue GitHub = unidad de trabajo** (granular); **tarea Redmine = saco de imputación** (genérico, p.ej. "UI/UX"). Cadena: rama → issue GH → tarea Redmine → proyecto → cliente. |
| D47 | Rama → issue | Ramas creadas desde la issue (botón GitHub "Create a branch", `gh issue develop`; `forge branch` en backlog, D69) → **vínculo oficial GitHub** (linked branches, vía API). Fallback: número inicial en el nombre (`56-…`). PR ↔ issue por `Closes #56`. Sin prefijos `rm-`/`gh-`. |

### Manager

| # | Tema | Decisión |
|---|---|---|
| D49 | Informe cliente | Importe principal = **coste** de los usos para Hiberus (D61); **tarifa API** como referencia. Desglose proyecto → tarea Redmine → issue/PR → modelo, horas Redmine y €/h IA. Export Excel y vista imprimible a PDF (D69). |
| D50 | Cierre mensual | **Checklist + recordatorios**: desde el día 25, la statusline y `forge status` recuerdan los días sin confirmar y cuántos días faltan para el cierre, y en la SPA lo hacen el contador de Horas y la acción principal de Tu trabajo. Checklist por persona (días con actividad confirmados, D62). El manager cierra. **Los días sin confirmar no bloquean el cierre**: el manager confirma que cierra con ellos «como están»; se quedan imputados por rama o como "Sin imputar" y sin horas en Redmine. Solo bloquean los modelos sin decidir y los usos sin valorar. Sin email ni Teams en MVP. |

## Valoración

| # | Tema | Decisión |
|---|---|---|
| D55 | Ingesta tardía | Los consumos que llegan para un **mes cerrado** se imputan y valoran con normalidad, pero **no tocan su snapshot**. En el siguiente cierre aparece una línea **"Ajustes de meses anteriores"** = (mes cerrado recalculado con los tardíos) − (snapshot), por proyecto. Reabrir es posible. El checklist de cierre avisa de dispositivos sin conexión desde antes de fin de mes. |
| D58 | Uso sin coste para Hiberus | **Forge no lo registra.** Canales que paga Hiberus (lista cerrada, confirmada 2026-12-06): Claude Code → Claude Enterprise; Claude Code vía proxy de Copilot (agente Claude de VS Code) → Copilot; Copilot CLI y Copilot en VS Code → Copilot; opencode + `litellm` → LiteLLM/TensorX; opencode + `github-copilot` → Copilot. Cualquier otro (p. ej. `opencode-go` o `zai-coding-plan`, planes personales) se descarta. El CLI recibe del servidor la lista de canales (`herramienta + proveedor`) que paga Hiberus y **descarta en local** los demás (claves personales, planes personales, modelos gratuitos), enviando solo un **contador** por canal descartado en el heartbeat (sin datos de uso), para que el manager vea si falta mapear alguno; si se añade (D96), `forge resync` recupera lo que el harness aún conserve. Modelos sin tarifa API (p. ej. exclusivos de Copilot): estado de alias `unpriced`, tarifa API "n/d", **no bloquean el cierre**. |
| D61 | Una sola cifra de coste | **Coste de un uso** = créditos × precio por crédito de la fecha, o los USD medidos (D81). Es la **única cifra de coste**: statusline, «Horas», PR, dashboards e informe cliente. |
| D73 | Uso fuera de Forge | El consumo de Copilot en github.com (chat web, revisión de PRs, coding agent) no lo ve Forge: **se acepta** (hoy nadie del equipo lo usa). Ese uso no aparece en Forge y explica una diferencia en la validación de unidades frente a la cuenta del vendor. |
| D81 | Suscripciones | Forge mide el **gasto en uso de modelos**. Asientos, cuotas incluidas, límites de uso y asignación de licencias a personas se gestionan en las herramientas corporativas y Forge no los modela. Cada **suscripción** (forma en que Hiberus paga el uso: Copilot, Claude Enterprise, LiteLLM/TensorX; Kiro más adelante) tiene una **unidad**: `credits`, con un **precio por crédito fechado** (Copilot: 0,01 $), o `usd` medidos (Claude Enterprise y LiteLLM: tokens × tarifa API, o el coste que reporte el harness). El coste de un uso es estable desde que se valora: no depende de lo que la persona gaste en el resto del mes. Validación mensual de **unidades** (créditos) frente a lo que cada persona ve en su cuenta. |

## Recolección

| # | Tema | Decisión |
|---|---|---|
| D56 | Corrección de recolectores | El contrato lleva `parserRev` (entero por recolector, se sube al cambiar la lógica de traducción). Mismo `eventId` con `parserRev` **mayor** y mes abierto → se **sustituyen las medidas** (auditado) y se recalculan imputación y valoración; igual o menor → no-op. `forge resync --tool X --since DATE` reinicia el cursor y vuelve a leer mientras el harness conserve los datos. Corregir una **medida** no contradice "no sobrescribir eventos para corregir precios". |
| D57 | Lectura fiable por harness | Verificado con datos reales y con ccusage: Claude Code escribe cada respuesta **ya terminada** (todas sus líneas llevan el recuento final), así que basta con ignorar la última línea si no acaba en salto de línea; no hace falta retener llamadas. Además: leer también `<session>/subagents/agent-*.jsonl`; `eventId` por `message.id` **sin `sessionId`** (Claude Code copia respuestas entre transcripts: forks de subagente, `/btw`, resume); descartar `<synthetic>`; llevar `usage.speed` (el *fast mode* se factura más caro). Resto de harnesses en `04-acl.md`. |
| D60 | Doble conteo | Una llamada puede aparecer en dos fuentes (investigado en código de VS Code y datos locales). **Una fuente manda por caso**: Copilot CLI (también lanzado desde VS Code o su terminal) → `session-store.db`, y se descartan sus spans OTEL; Copilot Chat de VS Code → fichero OTEL del extension host (el pipeline del Agent Host **no se activa**); agente Claude de VS Code → transcript de Claude Code (`entrypoint = sdk-ts`): **sin `requestId`** va por el proxy de Copilot → canal Copilot (unidades calculadas); con `requestId` → Claude Enterprise. Comprobado con prueba real (2026-12-06); los logs del OTEL de VS Code repiten tokens y se ignoran; las llamadas auxiliares a coste 0 se descartan. Detalle en `04-acl.md` § Doble conteo. |
| D64 | Distribución sin IT | **Sin firma de código ni trámites con IT.** Se evita cada punto que miran el SO y el antivirus: macOS instala por `curl` (no marca cuarentena → Gatekeeper no interviene; firma *ad-hoc* del linker de Go en arm64) y guarda credenciales en fichero `0600` (no llavero, que pediría permiso tras cada actualización); Windows instala por PowerShell en `%LOCALAPPDATA%\Programs\forge` con entrada en "Aplicaciones instaladas", recurso de versión, nombre claro en `Run`, sin UPX ni PowerShell ofuscado, credenciales con DPAPI. Daemon autorrecuperable (supervisor en Windows, `KeepAlive`/`Restart` en macOS/Linux, `--ensure` desde cualquier comando). **Verificación obligatoria** en equipos de Hiberus con el antivirus activo antes del despliegue; falso positivo → portal de muestras de Microsoft. Plan B solo si persiste: firma de código. |
| D65 | Centro Forge | `~/forge` (Windows `%USERPROFILE%\forge`) es el **centro de Forge en el equipo**, fijo y visible: `telemetry/` (ficheros que escriben los harnesses para Forge, p. ej. VS Code), `logs/`, `state/` (interno), `config.toml`, `README.md`. Lo nuevo se añade como carpeta de primer nivel. Binarios fuera (ubicación estándar del SO). El fichero de telemetría de VS Code se trunca tras consumirlo. |
| D66 | Contexto git | **Rama en el momento de cada llamada** desde el reflog local de git (`gitctx.branchAt`), para harnesses que no la guardan por llamada (opencode, Copilot CLI). **Alias SSH** del remoto resueltos con `ssh -G`. |
| D76 | Remote-SSH | **Fuera del MVP.** El uso de Copilot en VS Code conectado por SSH se ejecuta en el servidor remoto y no se recoge; `forge doctor` avisa si detecta workspaces `ssh-remote`. Remote-WSL sí se soporta (D14). |

## Imputación y horas

| # | Tema | Decisión |
|---|---|---|
| D52 | Horas Redmine del proyecto | Proyectos (IA por hora) e informe cliente usan las **horas de todo el proyecto**, no solo las exportadas desde Forge. El job `catalog.syncRedmine` lee `time_entries?project_id=…` con la clave de **cualquier miembro** del proyecto que la tenga configurada (permiso Redmine *Ver tiempo dedicado*) y guarda cada entrada por su id de Redmine (idempotente). Si ningún miembro tiene clave: "horas no disponibles", nunca una cifra parcial. ✅ Verificado en la instancia (2026-12-06): la clave de un miembro devuelve las imputaciones de todos. |
| D62 | Imputación sin fricción | (1) **Automático por rama**: rama → issue → campo "Redmine" → tarea (D46, D67). No hay carpetas de trabajo ni reglas (D85). (2) **«Horas»** es la única pantalla de revisión: cada día, una línea por tarea Redmine con horas sugeridas + coste; lo que no se imputó solo aparece como **"Sin tarea"**, agrupado dentro del día por repo y rama o por carpeta, y la persona lo asigna a una **tarea Redmine** o a una **issue GitHub** (Forge resuelve su tarea); arriba, las que usó en los últimos días. Nada se recuerda para otros días. **Confirmar día** fija tareas y horas y las envía a Redmine. **Diario**, porque semanal se olvida. Recordatorio en statusline/toast/SPA si ayer quedó sin confirmar. (3) El usuario no gestiona reglas ni carpetas: solo ve «Horas». (4) Cierre: checklist = días con actividad confirmados. |
| D67 | Issue → tarea Redmine | Campo **numérico "Redmine"** en los GitHub Projects (convención de nombre en todos) donde se escribe el **id de la tarea Redmine**, al crear o triagear la issue. Forge solo lo lee y lo valida (existe, abierta, proyecto dado de alta); si no vale, aviso en «Horas» y en salud. Si el campo se rellena más tarde, los usos pendientes de esa issue se imputan solos (salvo días confirmados, D70). Sin configurar qué Project usa cada proyecto. Permiso de la App: Projects **read**. Es una práctica nueva del equipo. (D11 descarta Projects *para mapear cliente/proyecto*; aquí solo se usa para issue → tarea Redmine.) |
| D68 | Catálogo antes del despliegue | La **lectura de Redmine** (proyectos, tareas, miembros, horas del proyecto) y la clave personal están en F2: el catálogo llega prerrellenado (el manager solo asigna el cliente) y «Horas» envía horas a Redmine desde el primer día. Sin datos por proyecto que configurar: la actividad la pone Redmine (D87). La jornada es común a todos (D84). |
| D70 | Día confirmado | **Confirmar un día congela la imputación de sus usos**: ni el campo "Redmine" de una issue ni una rama vinculada después los mueven. Solo **reabrir el día** (con el mes abierto) los recalcula; al reconfirmar, Forge corrige o borra en Redmine **solo sus propias entradas**. Los usos que llegan después de confirmar (dispositivo sin red) se imputan con normalidad y «Horas» los señala ("N usos nuevos desde la confirmación"); las horas enviadas no cambian salvo que se reabra. La **asignación manual** de un uso concreto es lo primero del algoritmo (gana a contexto activo y rama). |
| D71 | Varias tareas por día | «Horas» tiene **una línea por tarea Redmine**: los usos de sus issues y los asignados a ella directamente. Los usos sin tarea van a **"Sin tarea"** hasta que se asignan. **Una entrada de Redmine por tarea-día**. Dentro de cada tarea se ve el desglose por issue. |
| D72 | Horas sugeridas | Ventanas por **persona-día sin mirar la tarea** (un hueco > 30 min corta). Duración de una ventana = último uso − primer uso **+ 15 min** (un uso aislado = 0,25 h). La duración de cada ventana se reparte entre las líneas **en proporción al nº de usos**. Redondeo por línea al 0,25 h más cercano, mínimo 0,25 h si hubo uso. El total del día no supera el tiempo real de actividad (salvo redondeo). |
| D78 | Proyectos internos | Los proyectos internos son **proyectos Redmine** (Interno, Formación, I+D, Preventa…) que el manager asigna en el catálogo al cliente interno "Hiberus Industria 5.0". Se imputan a sus tareas como cualquier otra; Forge no decide qué va a interno. |
| D80 | Redmine, identidad y alcance | Redmine: tareas abiertas y cerradas, **sin subproyectos** (no se usan), miembros, usuario de la clave (`persons.redmine_user_id`) y reconciliación de entradas marcadas `[Forge]`. Títulos de sesión opt-in (D4) **fuera del MVP**. Keycloak accesible desde internet ✅. El CLI se publica en el servidor sin depender de la GitHub App. |
| D85 | Destino único: tarea Redmine | Toda imputación de gasto y horas va a **una tarea Redmine** de un proyecto (cliente o interno). La **issue GitHub** es el camino automático y aporta el desglose dentro de la tarea (p. ej. "UI/UX" → N issues con su gasto y horas). **Sin reglas** de carpeta ni de repo, sin carpetas de trabajo y sin repartos: hay demasiadas casuísticas para resolverlas de forma global y predecible. Lo que no llega por rama es responsabilidad de la persona en «Horas» (D62). Ayudas que no son reglas: agrupar dentro del día, recientes y resolución tardía del campo "Redmine" (D67). (2026-12-08) |
| D87 | Actividad Redmine | Forge **no envía actividad** en las entradas de horas: Redmine pone la **predeterminada de la instancia** (el desplegable «Actividad» sale relleno, comprobado 2026-12-08). Ni dato por proyecto en el catálogo ni elección en «Horas». Quien quiera otra actividad la cambia en Redmine; Forge no toca la actividad al reconfirmar. (2026-12-08) |

## GitHub y PR

| # | Tema | Decisión |
|---|---|---|
| D59 | Privacidad en PR y explicación | El comentario de coste en la PR desglosa **por herramienta, sin nombres** (D10: el detalle por persona solo lo ven managers dentro de Forge). La SPA incluye **Ajustes › Privacidad**: qué se recoge, para qué, qué no, quién ve qué y un ejemplo de evento. Sin trámite legal adicional: cada persona instala Forge conscientemente. |
| D75 | Coste de una PR | Cuentan los usos de sus issues de cierre y los usos en su rama head **desde la creación de la rama** (o de la PR si no se conoce) **hasta el merge o cierre**. Las **ramas de integración** **nunca** aportan uso por rama: en ellas trabaja todo el equipo y Forge no puede saber qué uso es de la PR, así que se prefiere un coste corto a uno inflado o duplicado. Forge las **detecta solo**, sin lista por repo ni pantalla: la rama por defecto del repo, `main`, `master`, `develop`, `release/*` y toda rama que sea **destino de alguna PR y no pertenezca a ninguna issue** (así `pre` o `staging` se aprenden con su primera PR y una rama de feature encadenada con issue sigue siendo de feature). Solo se aprende de PRs creadas tras instalar Forge: el historial no se importa, para no heredar ramas encadenadas sin issue de cuando no se exigían. (2026-12-08) |
| D79 | Privacidad en equipo pequeño | Se acepta que, en un equipo de 7, un proyecto de una sola persona (o una herramienta que en una PR solo ha usado una persona) permita deducir quién es. Se explica en Ajustes › Privacidad. |

## Personas, permisos y pantallas

| # | Tema | Decisión |
|---|---|---|
| D63 | Permisos | Los permisos los da **solo Keycloak**: `forge-user` y `forge-manager`. **Todo manager gestiona todos los proyectos** (catálogo, cierre) y ve el detalle por persona; no hay relación responsable↔proyecto. Un PM que deba editar el catálogo necesita `forge-manager` (y verá también el detalle por persona). |
| D82 | Tu gasto del mes | En Tu trabajo (D36), una hoja con el gasto del mes: una columna por día (confirmado o sin confirmar), el total, la previsión lineal a fin de mes y el coste en € de cada suscripción. Sin rojo: gastar no es un error. |
| D84 | Jornada y Personas | En la primera versión la **jornada es la misma para todos y fija**: 8,5 h de lunes a jueves y 7 h los viernes (fines de semana, 0). Es configuración del módulo `timesheets`, no un dato por persona. **No hay pantalla Personas**: el acceso viene de Keycloak (D63), el usuario de Redmine de la clave de cada persona y los equipos se ven en Ajustes; la jornada no se edita. |
| D83 | Personas sin rol funcional | Forge no clasifica a las personas por función (PM, QA, dev, manager): en un equipo pequeño y multidisciplinar no aporta. Los **permisos** son los roles de Keycloak (D63). El comentario de coste de la PR desglosa **por herramienta** (D37), así que Forge no necesita identificar al autor de la PR ni el login de GitHub de las personas. |

## Plan

| # | Tema | Decisión |
|---|---|---|
| D69 | Plan de fases | **3 fases, 20 paquetes** de una sesión: F1 recolección (uso interno), F2 valoración e imputación, con la lectura de GitHub (issues, ramas, campo «Redmine») para que la imputación sea automática desde el despliegue (→ despliegue a los 7), F3 PR y resultado, unidad de trabajo (Issues, ficha de la issue y notas de la semana), dashboards (Proyectos y Equipo) y cierre (P3.1 primero; después P3.4 → P3.2, y P3.3 en paralelo). Dos pistas paralelas tras P1.2. Fuera del MVP: TUI de «Horas» (`forge timesheet` muestra resumen y abre la web), `forge branch`, PDF generado en servidor (vista imprimible + Excel), simulación en otra suscripción. Equipo dueño de Keycloak y Postgres: sin dependencias externas para P1.2. |

## Unidad de trabajo y aprendizaje del equipo

Evidencia de qué datos se pueden obtener: `docs/research/telemetry-feasibility.md`.

| # | Tema | Decisión |
|---|---|---|
| D88 | Visión | Forge responde a tres preguntas: **Saber** (cuánto se gasta y a qué tarea se imputa), **Entender** (qué se consiguió y cómo se trabajó) y **Mejorar** (qué cambia el equipo). La **issue de GitHub es la unidad de análisis**: cuánto costó, cómo se trabajó y qué salió. La tarea Redmine es el destino contable (D85) y «Horas», la revisión diaria (D62). Todo entra en la primera versión. (2026-12-08) |
| D89 | Captura ampliada | El contrato añade dos campos por llamada: **`initiator`** (`user` = primera llamada tras un mensaje de la persona, `agent`, `subagent`, `compaction`; nulo si la fuente no lo da) y **`effort`** (nivel de razonamiento). Con ellos y lo que ya llega, el servidor deriva turnos de la persona, uso de subagentes, compactaciones, tamaño de contexto, tasa de caché y duración de sesión. Solo de las fuentes que ya se leen: no se abren ficheros nuevos con contenido. (2026-12-08) |
| D90 | Señales de resultado | **PR**: tamaño (±líneas, ficheros, commits), etapas (rama creada → lista para revisión → primera revisión → merge), **rondas de revisión** (commits distintos revisados por humanos; los bots no cuentan), CI en rojo antes del merge y re-runs, cerrada sin merge. **Issue**: tipo, etiquetas, reabierta y motivo de cierre. **Redmine**: horas estimadas de la tarea. La GitHub App añade *Checks: read* y *Actions: read*. Solo desde la instalación (D75). (2026-12-08) |
| D91 | Dónde se ve | (1) **Issues** y la **ficha de la issue**: sesiones e hitos (PR, revisiones, CI, merge) sobre un calendario, coste, forma de trabajar, resultado y horas, junto a lo normal de su tipo (mediana). (2) **Equipo**: los hallazgos del periodo y cinco vistas con medianas por tipo de issue, para la retro (D93). (3) **Notas de la semana**: observaciones de **cinco reglas fijas**, sin IA (contexto alto sin reiniciar, muchas compactaciones en una issue, esfuerzo alto en turnos cortos, caché baja, issue por encima de 2× la mediana de su tipo), anotadas al margen de cada issue en Tu trabajo. (4) Aviso de **contexto alto** en la statusline de Claude Code. (5) Referencia de lo normal en el comentario de la PR. Las comparaciones exigen al menos 10 issues entregadas del mismo tipo; con menos, no se muestran. (2026-12-08) |
| D92 | Visibilidad del aprendizaje | La persona ve su detalle, sus notas de la semana y los agregados del equipo sin nombres (en Issues, el trabajo de otros sale como «Otra persona»). El **manager ve todo**, incluidas las comparaciones entre personas y el Tu trabajo de cualquiera, para tomar decisiones. Se explica en Ajustes › Privacidad. Amplía D10 y D63. (2026-12-08) |
| D93 | Prácticas del equipo | Toda issue lleva **tipo de GitHub** (Bug, Feature, Task…); sin tipo, cuenta en la cohorte "Sin tipo" y la ficha lo avisa. **Retro mensual** de 30 min con Equipo: tres patrones y un experimento para el mes siguiente, anotado fuera de Forge. Forge no gestiona experimentos. (2026-12-08) |
| D94 | Fuera de alcance | Se descartan por complejidad o poco valor: OpenTelemetry en cualquier harness; los ficheros de conversación de VS Code (`chatSessions`, Chronicle, `chatEditingSessions`); herramientas por categoría; inventario de configuración de los harnesses; vínculo sesión → PR de los harnesses; detección de reverts; previsión de coste; líneas de código según el harness; quedarse o deshacer ediciones; reintentos y rate limits; bug → PR causante y change failure rate; co-firmas y commits del agente; "% de código hecho por IA"; observaciones generadas con IA; backfill histórico de GitHub; recolector de `git log` local; funcionalidad de experimentos. (2026-12-08) |
| D95 | Pantallas y navegación | La SPA se organiza por el relato de D88, no por funciones. Menú: **Tu trabajo** (`/`, D36), **Issues** (`/work-items`, con la ficha en `/work-items/:id`) y **Equipo** (`/team`); aparte, **Horas** (`/timesheet`, la revisión diaria de D62); el grupo **Gestión** con **Proyectos** (`/projects`), **Cierre de mes** y **Catálogo**; y **Ajustes**. El **informe de cliente** no está en el menú: se abre desde los meses cerrados de Cierre de mes y desde cada cliente en Proyectos. Lo pendiente se cuenta en el propio menú: días sin confirmar en Horas, cosas por decidir en Catálogo y equipos sin envíos o falta de clave en Ajustes. Sin rol de manager, Gestión solo muestra Proyectos. Detalle en `architecture/09-api-spa.md` y `design/visual-direction.md`. (2026-12-08) |
| D96 | Canales sin pantalla | La tabla de canales (herramienta + proveedor → suscripción, D58) es un **seed versionado**: se cambia con una migración, no desde la SPA. Es una lista cerrada de unas pocas filas que solo cambia cuando entra un harness o proveedor nuevo, y eso ya exige tocar el CLI. La suscripción **no viaja en el evento**: el evento guarda el canal observado y el servidor la resuelve, para poder corregir una asignación y revalorar los meses abiertos sin reescribir eventos. Los contadores de descartados se ven en Ajustes › Equipos, `/admin/health` y `doctor`. Se quitan la sección Canales del Catálogo y la escritura de `/channel-mappings` (2026-12-09). |
| D97 | Tarifa API | La tercera cifra de valoración (D3), lo que costaría el uso pagado directamente a la API del proveedor del modelo, se llama **tarifa API** (antes «precio catálogo»): `api_cost_usd`/`api_cost_eur`, `api_price_provider`, `api_price_version_id` y alias `unpriced` (antes `no_catalog`). «Catálogo» queda solo para los datos de imputación (clientes, proyectos, tareas, suscripciones), su módulo `catalog` y su pantalla `/catalog`. |
