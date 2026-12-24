# 04 · Capas anticorrupción (ACL)

Cada sistema externo habla su idioma. Una ACL es un adaptador que **traduce en ambos sentidos** entre ese idioma y el dominio, de forma que ningún formato externo (time_entry, nano_aiu, providerID…) contamine `domain/` ni `application/`. «Issue» es vocabulario propio (`03-domain.md` § Lenguaje ubicuo).

## Principios

1. **Puerto en `application`, adaptador fuera.** `application` declara el puerto con tipos del dominio (p. ej. `WorkTracker`, con la sesión de una clave). La ACL lo implementa.
2. **Traducción explícita y testeada.** Cada ACL tiene un `translator` puro (sin I/O) con tests sobre **fixtures con la forma de respuestas reales, sin datos reales** (`testdata/` en Go, `__fixtures__/` en TS) y un `client` fino de I/O.
3. **Validación en el borde.** Toda respuesta externa se parsea con Zod (TS) o structs estrictas (Go). Si el formato cambia, la ACL falla con error claro y métrica, nunca propaga datos corruptos.
4. **Tolerancia a campos desconocidos, intolerancia a semántica dudosa.** Los campos desconocidos se ignoran. Si falta un campo obligatorio o falla una comprobación de sentido, el registro se descarta y se cuenta (`forge doctor` y `/admin/health` lo muestran).
5. **Identidad externa opaca.** Los IDs externos se guardan como `ExternalRef(system, kind, externalId)`; el dominio nunca interpreta su formato.
6. **Solo interfaces publicadas.** Una ACL habla con lo que el fabricante documenta (API, webhook, telemetría), nunca con sus ficheros o bases de datos internas (D211).
7. **Lista blanca en fuentes con contenido (D4).** Las señales de los harnesses pueden llevar texto o el email de la cuenta. Se leen **solo** los registros y atributos de una lista blanca; de un atributo desconocido, el nombre y, si es un número, el valor (D104); nunca se vuelca un registro entero ni pasa a logs. Tests con fixtures comprueban que ningún texto llega al diario ni al contrato.
8. **Tiempos y reintentos (D138).** Cada llamada a un sistema externo tiene 30 s como máximo, cuerpo incluido (`integrations/http/fetch-text.ts`); las descargas de releases del CLI, 60 s, y el JWKS de Keycloak, 5 s. El cliente no reintenta, salvo el de Redmine ante un `Retry-After` corto (D146): lo hace pg-boss por job (5 veces, espera exponencial desde 1 min, máx. 1 h), menos en los de `reporting`, que repite su cron; agotados, el job queda `failed` y lo cuenta Salud.

## Mapa de ACL

| ACL | Lado | Dirección | Puerto(s) del dominio |
|---|---|---|---|
| Traductores de harness | CLI (Go) | señales OpenTelemetry → `UsageEvent v1` | contrato de ingesta |
| `channel_mappings` | Servidor (config) | `(tool, provider.raw)` → `Subscription` | `usage.subscriptionFor`, que llama `valuation` al valorar (D117) |
| `model_aliases` | Servidor | `model.raw` → `ModelRef` | `pricing.ResolveModel` |
| models.dev | Servidor | precios → `PriceVersion` | `pricing.PriceCatalogSource` |
| BCE | Servidor | XML de tipos → `FxRate` | `pricing.FxSource` |
| Redmine | Servidor | proyectos/tareas → candidatos de `Project`/`ChargeCode`; `TimeEntry` → time_entries | `catalog.WorkTracker`, `timesheets.TimeEntrySink` |
| GitHub | Servidor | issues/ramas/PRs/Projects → `WorkItem`/`ChangeRequest`; resumen → comentario PR | `catalog.CodeHost`, `reporting.PullRequestComments` |
| Keycloak | Servidor | claims JWT → `Person`/roles | `identity.IdentityProvider` |

---

## ACL de harnesses (CLI)

Cada herramienta publica su uso con OpenTelemetry; el receptor, el diario, la activación y la tabla de equivalencias están en `12-telemetry.md`. Aquí, lo que el traductor hace con esos datos hasta tener un `UsageEvent v1`.

Un traductor por herramienta en `cli/internal/translate`, puro (sin I/O), con fixtures con la forma de señales reales, sin datos reales, y su `parserRev` (D56).

- **Ejecutor**: recorre el diario por posición, traduce, aplica las comprobaciones comunes, descarta los canales que Forge no registra (D58) y guarda en una sola transacción de `state.db` los usos encolados, los que esperan su carpeta y la posición. Va por lotes, cada uno con su transacción, y una pasada dura como mucho 20 s por herramienta: lo que quede de un diario largo sigue en la siguiente. Repetirlo no duplica (D57). Una relectura va aparte, con su propia posición: no mueve la de lo nuevo ni vuelve a sumar lo descartado o lo malformado.
- **Comprobaciones de sentido** (D104): tokens, créditos y coste no negativos; donde la entrada incluye la caché (`12-telemetry.md` § Equivalencias), entrada ≥ caché antes de restarla; `occurredAt` ni en el futuro (más de 1 h) ni anterior a 2024; el evento cumple el schema del contrato. Si falla, el registro se descarta y se cuenta por motivo. El servidor repite la del futuro contra su reloj (rechazo `clock`, D114) y rechaza lo anterior a `FORGE_LAUNCH_DATE` (`before_launch`, D214).
- **Llamadas sin coste**: las auxiliares a coste 0 de VS Code (títulos, sugerencias de edición) y las que llegan sin tokens, por un fallo o una cancelación, se descartan sin contarlas como malformadas. El fallo y la cancelación se reconocen por `error.type`, `gen_ai.response.finish_reasons` (`interrupted` o `cancelled`) y `effect.fiber.interrupted` (`12-telemetry.md` § Qué se guarda): sin tokens y sin ninguno de ellos, la llamada está malformada. Una cancelada con tokens cuenta.

### Carpeta, repo y rama

- El traductor recibe la carpeta de cada llamada (`12-telemetry.md` § Carpeta, repo y rama) y resuelve `context.repo` y `context.branch` con `gitctx`, cacheado por ruta. Si la ruta no existe, `repo = null` y se conserva `path`. Al volver a traducir un uso no se resuelve otra vez: vale lo que se apuntó en el diario la primera (`12-telemetry.md` § El diario). Sin carpeta ni repo, el uso aparece en «Horas» como «Sin tarea», en el grupo «sin carpeta».
- **Repo canónico** desde `origin`: `host/owner/name`. Tras renombrar o transferir el repo, el clon mantiene el `origin` viejo: el servidor lo casa por `repositories.aliases` (D118). Si el host es un alias SSH (`git@github-trabajo:org/repo.git`), se resuelve con `ssh -G github-trabajo` (campo `hostname`), cacheado por alias (D66).
- **Rama en el momento de la llamada** (D66): `gitctx.branchAt(repo, t)` la obtiene del reflog local (`.git/logs/HEAD` del worktree: cada `checkout: moving from A to B` con su hora). Solo metadatos de git, nunca código. Sin reflog o con `t` anterior a la entrada más antigua → `branch = null` (el uso queda «Sin tarea» en «Horas», D85).
- **Ruta normalizada**: home por `~`, separador `/`, sin el nombre de usuario, tampoco en una carpeta que lleva un home en su nombre, con guiones, como las temporales de Claude Code: el propio se cambia por `~` y se conserva el resto (`/tmp/claude-1000/-home-ana-dev` → `/tmp/claude-1000/~-dev`), y con el de otra raíz u otro usuario (`-mnt-c-Users-ana-dev`) el nombre entero queda en `~`, porque el guion no dice dónde acaba el usuario; `pathKind` indica el origen.

### Claude Code

- `provider.raw = "anthropic"` en la terminal; en VS Code, según quién pague (§ Quién paga en VS Code); `reported.costUsd = null`: el coste sale de los tokens (D81).
- Cuenta todas las llamadas que cobra: hilo principal, subagentes, compactación, sugerencias (`prompt_suggestion`) y títulos (`generate_session_title`).
- Una llamada cortada a mitad llega con `request_status` desde la versión 2.1.349, con la salida estimada: cuenta con esos tokens y `estimated = true`. En las versiones anteriores no llega.
- El `request_id` de su clave es la cabecera `request-id` de la respuesta del modelo. Si un intermediario la quita, la llamada llega sin él y se cuenta como malformada.
- Claude Desktop cuenta como Claude Code de terminal; la versión es la de la aplicación.
- Los subagentes comparten sesión con quien los lanza (D109). `/clear` abre sesión nueva.

### Copilot (CLI y VS Code)

- **De quién es la llamada** (`provider.raw`). La misma regla para Copilot CLI y los agentes Copilot y Local, y vale el primero que se cumpla:
  1. Trae nano AIU → `github-copilot`, diga lo que diga el proveedor: es lo que cobra GitHub.
  2. `gen_ai.provider.name` está y no es `github` → ese proveedor.
  3. Trae `server.address` → `personal-key`. Así llegan en el agente Local las claves de OpenAI, OpenRouter, xAI o Azure, que dicen `github`. No se guarda qué servidor es.
  4. Si no → `github-copilot`, con las unidades calculadas por tokens.

  Los casos 2 y 3 usan una clave o un modelo de la persona y se descartan por su canal (D58): los de `copilot_cli` y `copilot_vscode` nombran `github-copilot` y no llevan comodín. Si además llegan sin conversación, como puede pasar en el agente Local, se descartan sin sumar en ese contador ni contar como malformadas. Se confirma con cuenta real en P4.2d.
- `reported.credits` = nano AIU / 1e9: el contrato no conoce el nano AIU. 1 AIU = 1 crédito = 0,01 $ ([referencia de OpenTelemetry](https://docs.github.com/en/copilot/reference/enterprise-administrators/opentelemetry-reference), [uso y facturación](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/usage-and-billing); comprobado en 1.742 de 1.742 llamadas).
- **Las tarifas de GitHub difieren de su tabla publicada**: el coste es siempre el nano AIU, **nunca** una tabla de precios fija. `github.copilot.cost` y los multiplicadores de petición no son dinero.
- `~/.copilot/data.db` es de la app de escritorio de Copilot y guarda un token de GitHub: Forge nunca lo abre.

### Quién paga en VS Code (D58, D60)

| Agente | Canal |
|---|---|
| Copilot y Local | Copilot; con una clave de la persona, ninguno: se descarta |
| Codex | Copilot (D213) |
| Claude, con un modelo del grupo **Copilot** (o sin elegir proveedor, con sesión de GitHub) | Copilot, por el proxy de VS Code (`anthropic.custom_base_url = true`). Sin nano AIU: unidades `calculated` a partir de los tokens |
| Claude, con un modelo del grupo **Anthropic** | La cuenta de Claude Code de la persona; en Hiberus, Claude Enterprise (`anthropic.custom_base_url = false`) |

Sale del código de VS Code 1.151.1: a Codex le pone siempre su proxy, y a Claude, `ANTHROPIC_BASE_URL` solo con un modelo del grupo Copilot. Ese atributo dice si la variable está puesta. Si no viene, Copilot: es lo que usa VS Code sin elegir proveedor. En la terminal no se mira, porque ahí es el intermediario de la persona o de su empresa.

Con un modelo del grupo Anthropic, Claude hereda el entorno de VS Code. Si la persona o su empresa tienen ahí su propio `ANTHROPIC_BASE_URL`, el atributo también es `true` y Forge carga a Copilot una llamada que no pagó. Nada en la señal lo distingue. Quién paga en cada caso se confirma con una cuenta real en P4.2d.

### opencode v2

- `reported.costUsd` **tal cual, también si es 0**: el servidor decide si valora con `fallback_price_provider` (D29). Con `github-copilot` y `cost > 0`, además `reported.credits = cost × 100`; con `cost = 0`, sin créditos, y el servidor los calcula por tokens (D101).
- Con LiteLLM, `cost` = tokens × el precio de la configuración global de opencode (`provider.litellm.models.<m>.cost`). `forge doctor` avisa de modelos sin precio (D101): lee esa configuración (`~/.config/opencode/opencode.json` o `.jsonc`; la de `OPENCODE_CONFIG`, que guarda `forge setup`) con lista blanca, **solo** los nombres de modelo y su `cost`; nunca `options`, `apiKey` ni otras claves, y no se vuelca en logs ni errores. Test con un fixture que lleva una `apiKey`.
- **Compactación**: sus llamadas no traen tokens, así que su uso es el total de la sesión (`session.get`) menos **lo ya contado**: llamadas y compactaciones anteriores, también las descartadas por su canal (D58), que si no se cobrarían aquí. Una malformada no se resta: su gasto sale en la siguiente compactación. Se lleva por sesión en `state.db`, porque el diario solo llega a 30 días.
  - **Cuándo compactó**: si un span `SessionCompaction.compact` o `SessionCompaction.background` es el padre de un `LLM.compile`. Ese span da la clave y la hora. Los dos salen también sin compactar, y entonces no hay gasto. El hijo puede llegar en un envío anterior al del padre: se espera al padre.
  - **En segundo plano**, que es como compacta por defecto, el gasto entra en el total de la sesión al generar el resumen, se use o no después. El `SessionCompaction.compact` que lo aprovecha sale sin `LLM.compile`: no es otra compactación. Falta comprobar una que se corta o falla a mitad, y una cuyo resumen opencode sustituye por otro (P4.2c).
  - **Unidades**: en `session.get`, `tokens.input` no incluye la caché ni `tokens.output` el razonamiento, al revés que en los spans. Antes de restar, a la entrada se le suman `cache.read` y `cache.write`, y a la salida, `reasoning`.
  - **Cuándo se resta**: el daemon pide el total cuando ya ha llegado ese span y la sesión no está en `session.active` (si está, espera a otra pasada). Hacen falta las dos cosas: mientras compacta en segundo plano, la sesión no sale ahí. Resta en la pasada siguiente las llamadas acabadas antes de pedirlo, cuyos spans ya han llegado. Restar antes las contaría dos veces. Si compactó varias veces sin quedar libre, todo va en la última. Si la resta da cero, no hay uso y se da por hecha.
  - **Sesión anterior a Forge**, creada antes de activar opencode por última vez (la hora en que Forge puso la variable, que se guarda en `settings`; si ya estaba puesta y no hay hora guardada, porque se perdió `~/forge`, la de ese momento): la primera vez que queda libre, compacte o no, la resta fija una **línea base** que entra en lo ya contado y no genera uso: si no, todo lo anterior saldría como una sola llamada de hoy. Mientras no haya ninguna hora guardada, se trata así toda sesión.
  - **Al volver a traducir**, una sesión que ha compactado o tiene línea base no se corrige: sus usos, también los descartados por su canal, se vuelven a encolar con las medidas y el `parserRev` que apuntó el diario. Con la siguiente compactación su suma es el total de la sesión, y corregir solo las llamadas contaría dos veces la diferencia. Si el servidor los tiene, no cambia nada; si no (una copia restaurada, D127, o un canal recién mapeado, D58), los recupera. En las demás sesiones se corrigen los usos y, con ellos, lo ya contado.
  - **Si el total es menor que lo ya contado** en algún token, no hay uso: se cuenta una vez como malformado (`total_below_counted`) y esa resta se da por hecha. El coste se redondea a 1e-9 antes de comparar.
  - Al servicio se le pregunta con el binario de opencode (`opencode service status` y, solo si está en marcha, `opencode api …`), con tiempo máximo y solo cuando hay algo pendiente. Nunca con `--standalone`: con el servicio parado, se espera.
  - Junta el gasto de títulos y `generate` (el 0,05 %, D101) y no dice el modelo: se toma el de la sesión, aunque `agents.compaction.model` fije otro.
- **Subagentes**: cada uno es una sesión con `parentID` → `session.parentExternalId` e `initiator = subagent` (D109).
- El **toast** usa la API de plugins v2: una carpeta `~/.config/opencode/plugins/forge/` con `tui.js` que exporta `{id, setup(ctx)}`; el aviso es `ctx.ui.toast.show({title, message, variant})` y los eventos llegan por `ctx.data.on(tipo, fn)`. Un plugin solo con JS no importa `@opencode/plugin`.

### Codex

- Terminal: `provider.raw = "openai"`, canal propio, a 0 € con su tarifa API (D213). VS Code: `provider.raw = "github-copilot"`, canal Copilot.
- La interfaz pide el título de cada sesión con otra `conversation.id`: cuenta como una sesión más, de una sola llamada.
- El email, el id de cuenta, el nombre del equipo y los comandos que trae no pasan del receptor (D4).

### Kiro (fase posterior)

Solo créditos por interacción (sin tokens). `tokens` a cero, `estimated=true`, `reported.credits`. Fuente por investigar.

---

## ACL de Redmine (servidor)

Autenticación: **clave de acceso a la API personal** de cada persona (`X-Redmine-API-Key`), cifrada en BD (D18). Forge actúa como esa persona. Un **401** marca la clave como inválida (`credentials.invalid_at`, contador de Ajustes y «Forge no puede enviar tus horas a Redmine.») y no se vuelve a usar hasta guardar otra; para leer las horas de un proyecto (D52) se prueba la siguiente clave.

**Cuándo y cuánto (D146)**: `catalog.syncRedmine` cada hora, al arrancar el worker, con «Sincronizar», al guardar una clave y al dar de alta o recuperar un proyecto (D148). Lee con cada clave sus proyectos visibles (candidatos, D147) y, de cada proyecto del catálogo no archivado, con la clave de un miembro si la hay (si no, de cualquiera que lo vea): miembros, tareas y las horas del mes actual y el anterior. Un 403/404 de un proyecto pasa a la siguiente clave; si ninguna lo ve, no se toca nada de ese proyecto. Peticiones en serie; 429/503 con `Retry-After` ≤ 30 s → espera y repite una vez; otro fallo corta la pasada (reintenta pg-boss). Si una tarea no trae `status.is_closed` (Redmine < 5.1, como la instancia de Hiberus), el estado cerrado sale de `GET /issue_statuses.json`, que se pide una vez por pasada y clave; en esa lista la instancia solo pone `is_closed: true` en los cerrados, y un estado sin la clave está abierto.

**Paginación**: todo listado se recorre entero (`offset` y `limit=100` hasta `total_count`). Solo se marca algo como borrado o desaparecido (`deleted_at`, tareas, miembros, D119) si la lectura de ese rango terminó completa; una lectura a medias no borra nada. En GitHub igual: `per_page=100` y cursores de GraphQL hasta el final.

| Redmine | Dominio | Notas |
|---|---|---|
| `GET /users/current.json` | `persons.redmine_user_id` | Al guardar la clave: la valida, exige que `mail` coincida con el email de Keycloak (si no, 422; si Redmine no lo devuelve porque la cuenta tiene «Ocultar mi dirección de correo», 422 que explica cómo desmarcarlo) y fija el usuario Redmine de la persona; cambiar a otro usuario con entradas ya enviadas → 409 (D120) |
| `GET /projects.json` (los visibles por la persona) | candidatos de `Project` con `ExternalRef(redmine, project, id)` | Prerrellenan el catálogo (D23); un manager les asigna uno de los clientes de Forge y los da de alta. Redmine no aporta el cliente (D86). Cada proyecto Redmine es independiente y se lee sin sus hijos (D80). Del listado se guardan `status` (≠ 1 → cerrado) y `parent`: un proyecto con hijos o cerrado no se ofrece como candidato (D149) |
| `GET /projects/{id}/memberships.json` | `project_members` | Elección de la clave con la que leer las horas del proyecto (D52) y tareas que se sugieren a cada persona en «Horas». Copia: el miembro ausente se borra (D119) |
| `GET /issues.json?project_id=…&set_filter=1&f[]=subproject_id&op[subproject_id]=!*&f[]=status_id&op[status_id]=*` | `ChargeCode` con `ExternalRef(redmine, issue, id)`, estado, asignado y **horas estimadas** (`estimated_hours`, D90) | Abiertas **y cerradas** (para detectar cierres, D67). Las tareas Redmine son **partidas**, no work items (D46). La ausente se consulta con `GET /issues/{id}.json` y la primera clave que la vea (un 403 prueba la siguiente, D153): 404, o 403 con todas las claves → borrada; en otro proyecto del catálogo → movida; en uno fuera → `unknown_project`; si alguna clave no pudo contestar (401 o fallo) y ninguna la ve, no se toca. Cada pasada vuelve a preguntar por las dadas por borradas en los últimos 60 días y recupera las que existen. Borrada o cerrada → fuera del selector y sus work items con `charge_code_error` (D119) |
| `GET /time_entries.json?<fechas>&f[]=user_id&op[user_id]==&v[user_id][]=me` | en cada pasada, los últimos 60 días de cada clave → `external_projects.last_hours_on` (candidatos con horas recientes, D148) | Solo lectura |
| `GET /time_entries.json?project_id=…&<fechas>&f[]=subproject_id&op[subproject_id]=!*` | horas de **todo el proyecto** → `project_time_entries` (D52; también el aviso de jornada) | Con la clave de un miembro o, si no hay, de cualquiera que lo vea, con *Ver tiempo dedicado* (verificado en la instancia con la de un miembro); upsert por id Redmine; entradas desaparecidas → `deleted_at`, solo si leyó la clave de un miembro |
| `TimeEntry` de una tarea-día confirmada | `POST /time_entries.json` (`issue_id`, `spent_on`, `hours`, `comments`); `PUT`/`DELETE /time_entries/{id}.json` al reabrir y reconfirmar | Sin `activity_id`: Redmine pone la actividad predeterminada de la instancia (D87). El `PUT` no envía actividad, para no pisar la que la persona haya cambiado en Redmine. 401 → clave inválida; 403, 404 al crear y 422 (`{"errors": [...]}`, cuyo texto se guarda como motivo) → rechazada; 404 en `PUT`/`DELETE` → la entrada no existe; el resto, transitorio (D160) |
| `GET /time_entries.json?<fechas del día>&f[]=user_id&op[user_id]==&v[user_id][]=me` | entradas de la persona ese día, antes de enviar | Reconciliación (D70): del comentario solo se mira si empieza por `[Forge]`; no se guarda ni sale del adaptador |

Filtros de horas: la instancia de Hiberus ignora `from`/`to`, `spent_on=><…` y `user_id` sueltos (devuelve todas las horas visibles) y solo respeta la sintaxis de consultas de Redmine; `<fechas>` es `set_filter=1&f[]=spent_on&op[spent_on]=><&v[spent_on][]=desde&v[spent_on][]=hasta`. `project_id` suelto sí se respeta. Además, el adaptador descarta lo que llegue fuera de la ventana pedida (comprobado con `curl` el 2026-12-11).

Subproyectos y estados (sonda del 2026-12-14, `docs/research/redmine-probes.md`): la instancia tiene proyectos con hijos y, por defecto, un proyecto incluye las tareas y horas de sus hijos; también ignora `subproject_id` y `status_id` sueltos. Por eso tareas y horas se piden con `f[]=subproject_id&op[subproject_id]=!*` (y las tareas con `f[]=status_id&op[status_id]=*`), y el adaptador descarta lo que llegue de otro proyecto. Sin esto, un padre del catálogo arrastraría las tareas de sus hijos (que «saltarían» de proyecto en cada pasada) y sus horas se contarían dos veces.

`comments` de la entrada: `"[Forge] #56 Cambiar color botón X; #57 …"` (títulos de work items — metadatos de GitHub, no contenido de prompts), recortado a 255 caracteres.

**Reconciliación (D70).** `POST` no es idempotente. Forge guarda el id de cada entrada creada (`time_entry_exports`); cada envío lee antes las entradas de esa persona y día y, si una fila aún no tiene id (p. ej. un `POST` que falló sin respuesta), adopta la que tenga prefijo `[Forge]` y la misma tarea y no sea ya de otra fila. Transiciones de cada fila en `05-attribution.md` § Envío a Redmine (D160). Al reabrir y reconfirmar un día, Forge actualiza o borra **solo** las entradas que creó; nunca toca las que la persona haya creado a mano en Redmine.

## ACL de GitHub (servidor)

GitHub App de la organización (D17/D28), en `integrations/github`: JWT de la App (RS256) → token de la instalación de la organización (`GET /orgs/{org}/installation`, `POST /app/installations/{id}/access_tokens`, se renueva 5 min antes de caducar; si GitHub lo rechaza, se vuelve a buscar la instalación, por si la App se reinstaló) → REST (repos, CI y comentario de la PR) y GraphQL (issues y PRs). Sin Octokit: `fetch` + Zod como el resto de ACL. **Webhooks (D121)**: `POST /webhooks/github` comprueba la firma HMAC, se deduplican por `X-GitHub-Delivery` (`webhook_deliveries`, 7 días) y solo encolan la relectura del recurso (`catalog.githubSignal`, último estado), así que el orden y la repetición no importan; la sincronización periódica (`catalog.syncGithub`, cada 15 min, D151) cubre los perdidos: relee una a una las issues abiertas guardadas que no vienen en la lista del repo, antes de guardar lo leído, para que una transferida llegue a su destino como la misma issue. Por el número de antes de una transferida, GraphQL responde `NOT_FOUND`, igual que con una borrada: se pregunta entonces a REST (`GET /repos/{org}/{repo}/issues/{n}`), que redirige al destino (301) o da 404 o 410 si no existe. Si lo que no se ve es el repo entero, no se toca nada suyo. Tres excepciones: los datos del repo que trae el aviso (nombre, rama por defecto y visibilidad) se guardan tal cual y los corrige la siguiente sincronización; `issues.deleted` marca la issue como borrada sin releer; y `create` no trae fecha: la de creación de la rama es la de llegada del aviso, se guarda en `branches` solo si no existe (D122) y el aviso relee al momento las issues abiertas del repo para ver su vínculo (F027, D151). En GraphQL solo `NOT_FOUND` se trata como «no existe»; cualquier otro error (p. ej. `FORBIDDEN` en `projectItems`) corta la pasada, para no vaciar el campo «Redmine» por un permiso. Permisos: *Issues: read*, *Pull requests: read & write* (comentario), *Contents: read* (leer ramas; *write* solo cuando llegue `forge branch`, backlog D69), *Metadata: read*, organización *Projects: read* (solo se lee el campo "Redmine", D67), *Checks: read* y *Actions: read* (CI de las PRs, D90). Webhooks: `issues`, `pull_request`, `create` (rama), `repository`, `projects_v2_item`, `pull_request_review`, `check_suite`, `workflow_run`.

| GitHub | Dominio |
|---|---|
| Issue | `WorkItem` (`ExternalRef(github, issue, <github_id del repo>#<número>)`, título, estado, repo) |
| Repo: `id`; webhooks `repository.renamed` / `repository.transferred` y sincronización periódica | `repositories.github_id`; nombre nuevo en `canonical` y el viejo en `aliases` (D118). `repository.default_branch` de cualquier payload → `default_branch` (rama de integración, D75) |
| `issues.transferred` (`changes.new_issue`, `changes.new_repository`) | Mismo `WorkItem` con repo y número nuevos; la referencia vieja queda como alias en `external_refs` (`github`, `issue`, `<github_id del repo>#<número>`, D118): un uso en `56-…` del repo viejo sigue llevando a la misma issue. Destino fuera de la App → como borrada. Si la sincronización ya había creado el destino, no se fusionan: el origen se marca borrado |
| `issues.deleted` | `work_items.deleted_at`; sus usos siguen imputados (D118) |
| Rama vinculada a issue (`linkedBranches` GraphQL) | `WorkItem.branches[]` — **vínculo oficial** (D47). Los vínculos no se borran: si la rama cambia de nombre, se añade el nuevo (D118) |
| Número de issue al principio del nombre de la rama, con prefijo opcional (`56-…`, `feat/56-…`; nunca en `release/*`) | pista de `WorkItem` (fallback) |
| PR | `ChangeRequest` (rama head y su creación, rama base, estado, fechas, issues que cierra `closingIssuesReferences`). Solo PRs creadas tras instalar la GitHub App, sin importar historial (D75); las que Forge ya tiene se siguen actualizando aunque la App se reinstale |
| Issue: tipo (`issueType`, webhook `typed`), `labels`, `stateReason`, `closed_at`; eventos `reopened` de la *timeline* | Tipo, etiquetas y cierre del `WorkItem` (D90, D93); reaperturas en `work_item_events` (D121) |
| PR: líneas añadidas y borradas, ficheros, commits, borrador, lista para revisión y merge (de la fila «PR por GraphQL») | Tamaño y etapas del `ChangeRequest` (D90) |
| Revisiones: `reviews` de GraphQL (`state`, `author.__typename`, `submittedAt`, `commit.oid`) | `change_request_reviews`; **ronda** = `commit.oid` distinto con alguna revisión de `__typename = User` (bots fuera, también `copilot-pull-request-reviewer[bot]`). Cuerpos de revisión: nunca |
| CI: `check_suite` / `workflow_run` completados (`conclusion`, `run_attempt`) por **SHA de la head** (`pull_requests[]` puede llegar vacío) | `change_request_checks`: en rojo antes del merge = alguna `failure` o `timed_out` en cualquier head de la PR; re-run = `run_attempt > 1`. Se excluye el check de Copilot y no cuentan `action_required`, `skipped` ni `neutral` |
| Campo numérico "Redmine" del Project = id de la tarea Redmine | `WorkItem.chargeCodeId` (D67) |
| PR por GraphQL (`pullRequests` ordenadas por `UPDATED_AT` y `pullRequest(number)`): `state`, `isDraft`, fechas, `headRefName`/`baseRefName`/`headRefOid`, tamaño, `closingIssuesReferences`, `reviews` (`id`, `state`, `submittedAt`, `commit.oid`, `author.__typename`) y el primer `ReadyForReviewEvent` | `change_requests` (D175: `MERGED` → `merged`, `CLOSED` → `closed`, `OPEN` → `draft` u `open`), `change_request_work_items`, `change_request_reviews` (sin las `PENDING`; humano = `__typename` `User`). Webhooks `pull_request` y `pull_request_review` releen la PR (D121) |
| CI de un SHA: `GET /commits/{sha}/check-suites` (las de apps que no son Actions), `GET /actions/runs?head_sha=` y, para un run relanzado, `GET /actions/runs/{id}/attempts/{n}` de los intentos anteriores (el listado solo da el último) | `change_request_checks` de cada PR con esa head (por SHA o, si aún no se releyó, abierta con esa rama). Webhooks `check_suite` y `workflow_run` con `action = completed` releen el SHA. Sin Actions en el repo (404): sin CI. Fuera Copilot (app `copilot*` y runs `dynamic`), lo que no ha terminado, `display_title` y el mensaje del commit |
| Repo: `visibility` (REST y GraphQL; sin ella, `private: true` → privado) | `repositories.visibility`; en los públicos no se comenta (D177) |
| Coste de la PR por herramienta y tarea (`PrCostRow`) | comentario PR con marcador `<!-- forge:pr-cost -->` (upsert, no duplicar): `POST /issues/{n}/comments`, `PATCH /issues/comments/{id}` (404 → se busca por el marcador o se crea) y `GET /issues/{n}/comments` para buscarlo entre los de bots |

**Campo "Redmine"** (D67): campo de tipo **número** llamado `Redmine` en cada GitHub Project (convención; no se configura por proyecto). Quien crea o triagea la issue escribe el id de la tarea Redmine (`4521`). Forge no escribe en Projects:
1. Webhook `projects_v2_item` **y** sync periódico → leer el valor del campo `Redmine` del item. El webhook está en *public preview*, la doc solo indica disponibilidad `organization` y su payload de `edited` trae el id del campo, no el valor: se relee por GraphQL (`fieldValueByName`) y el sync periódico es imprescindible.
2. Buscar `ChargeCode` con `ExternalRef(redmine, issue, 4521)`. Existe, abierta y de un proyecto del catálogo → `WorkItem.chargeCodeId` → `attribution.recompute`. El valor se guarda tal cual en `work_items.charge_code_ref`; solo se vuelve a resolver si cambia.
3. No está en el catálogo → se consulta una vez a Redmine para dar el motivo (D153): `not_found` o `unknown_project` (o se da de alta la partida si su proyecto ya está en el catálogo). Cerrada o borrada → se enlaza con `closed`/`not_found` y la imputación la salta (D150). En todos los casos, aviso en «Horas» de quien trabajó en la issue y en `/admin/health`. Cada pasada enlaza sola las que ya casan.
4. Issue en varios Projects con valores distintos → no se enlaza y aviso (resultado determinista).

## ACL de precios y tipos de cambio

- **models.dev** (`https://models.dev/api.json`, `integrations/modelsdev`): por cada `providers[p].models[m]` → `CatalogModel` (nombre, `open_weights`, `limit.context`, `canonical_model_id` si lo declara) y, si trae `cost`, `PriceVersion(provider, model, components, validFrom)` con `cost.{input,output,cache_read,cache_write,reasoning,context_over_200k,tiers}` en USD/1M tokens. Una entrada sin la forma esperada se descarta y se cuenta; un fichero sin ningún modelo reconocible es un error. Solo se inserta versión nueva si cambia algún componente; vale desde el día de la sincronización que lo ve (D137). Los modelos se guardan en `catalog_models` con su clave normalizada y su canónico para la coincidencia automática de alias (D139).
- **BCE** (`integrations/ecb`): `eurofxref-hist-90d.xml` cada día (cubre también los huecos de un servidor parado hasta ~80 días) → un `FxRate(USD→EUR, date)` por día, `1 / rate` con 6 decimales. Fines de semana, festivos y hoy antes de que publique: el último publicado, marcado `carried`, que el publicado sustituye al llegar (D137). La valoración no usa las filas `carried`: toma el último publicado en o antes del día (D141). **Carga inicial** y huecos más antiguos: `eurofxref-hist.xml` (histórico completo, mismo formato) desde la fecha del consumo más antiguo. El job `pricing.snapshot` corre a las 17:30 de Madrid (el BCE publica hacia las 16:00) y al arrancar el worker.
- **Carga inicial de precios**: el primer snapshot de models.dev se guarda con `valid_from` = fecha del consumo más antiguo en `usage_events` (puede haber usos anteriores al primer snapshot). Si un precio cambió en ese intervalo, se corrige con una migración que inserta la versión con su `valid_from` (como los canales, D96; sin endpoint) y el barrido revalora los periodos abiertos.

## ACL de Keycloak

JWT validado por JWKS (emisor, `aud=forge-api` y `azp` de `forge-cli` o `forge-web`, D188). Claims → `Person` (`sub`, `email`, `name`); roles de cliente `forge-user`, `forge-manager`. Un token que no vale da 401; si no se puede comprobar porque Keycloak no entrega sus claves, 503 (D216). Alta automática de `Person` en el primer acceso. Los roles de Keycloak son los únicos permisos (D63, D83). Keycloak es accesible desde internet (dispositivos fuera de la red de Hiberus) ✅.
