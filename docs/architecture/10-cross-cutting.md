# 10 · Transversal: seguridad, privacidad, operación, testing

## Seguridad

| Aspecto | Medida |
|---|---|
| Identidad | Keycloak (lo gestiona el equipo; accesible desde internet para dispositivos fuera de la red; realm como código en `deploy/keycloak/`, con mapper de audiencia `forge-api`). Clientes sin *full scope*: su scope son solo los roles de `forge-api`, así que un token de Forge no lleva la audiencia ni los roles de otras apps del realm; la API exige `aud=forge-api` y `azp` de un cliente de Forge, porque en un realm compartido los tokens de otras apps también pueden llevar `aud=forge-api` (D188). Clientes: `forge-web` (público, PKCE), `forge-cli` (público, device authorization grant, `offline_access`), `forge-api` (bearer-only). Roles de cliente: `forge-user`, `forge-manager` |
| Tokens en dispositivo | Refresh token en `~/forge/state/credentials`: cifrado con **DPAPI** de usuario en Windows; fichero `0600` en macOS/Linux/WSL. **No** se usa el llavero: sin firma de código, macOS pediría permiso tras cada actualización (D64). Solo el daemon refresca (lock), para evitar carreras con la rotación de refresh tokens |
| Dispositivos | Registro vinculado a persona; revocables desde SPA; el servidor rechaza eventos de dispositivos revocados o que no son de la persona del token |
| Secretos de terceros | Clave Redmine cifrada AES-256-GCM. Claves maestras en un **anillo** (`FORGE_ENCRYPTION_KEYS`, secreto del `.env` del servidor: `versión:<32 bytes en base64>` separadas por comas, la activa primero); cada credencial guarda su `key_version`. Sin anillo (o sin `FORGE_REDMINE_URL`), Forge arranca sin Redmine. Rotar = añadir una versión, activarla y reiniciar `forge-api` y, después, `forge-worker`, que vuelve a cifrar con ella las credenciales guardadas con otra (D219); la versión antigua se retira cuando ninguna fila la usa. Copia del anillo fuera del servidor (gestor de secretos del equipo), junto al procedimiento de copias. Clave privada de la GitHub App y secreto del webhook, en el `.env` del servidor |
| Receptor de telemetría (equipo de la persona) | Solo `127.0.0.1`, `Content-Type: application/json` obligatorio en los envíos, sin `Origin` y con el `Host` de este equipo, para que ninguna página web pueda escribir ni leer; guarda solo atributos de la lista blanca y, de los desconocidos, el nombre y los números (`12-telemetry.md` § Seguridad y privacidad) |
| Webhooks | Verificación HMAC `X-Hub-Signature-256` |
| Transporte | HTTPS vía proxy inverso existente en Hetzner |
| SPA | Tokens solo en memoria (`oidc-client-ts`; sin `localStorage` ni `sessionStorage`): durante la sesión, el token se renueva con el refresh token, sin iframes; al recargar, la SPA vuelve a pedir el login a Keycloak con una redirección de página completa y, con su sesión viva, vuelve sin pedir nada (no depende de cookies de terceros). Solo el `state` y el `code_verifier` de PKCE pasan por `sessionStorage` mientras dura la redirección . El issuer y el cliente los da `GET /v1/web/config`. Mismo origen que la API, sin CORS. La API sirve en todas sus respuestas la `Content-Security-Policy` restrictiva (`default-src 'self'`, `script-src` y `style-src` `'self'` sin `'unsafe-inline'`; `connect-src` solo la propia API y el origen del issuer de Keycloak; `object-src 'none'`, `base-uri 'self'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin` y `frame-ancestors 'none'`. Los títulos de GitHub y Redmine se muestran como texto, nunca como HTML |
| Entrada | Validación Zod de todo payload (en la ingesta de `usage-event.v1`, `strip`: los campos desconocidos se ignoran y se registran, D112); límites de ingesta: lote ≤ 500 eventos, cuerpo ≤ 1 MB comprimido y ≤ 10 MB descomprimido (se corta al pasar, sin descomprimir más), 60 lotes/min por dispositivo (30.000 eventos/min: volver a traducir los 30 días del diario cabe de sobra) con 429 y `Retry-After`, `tools` y `doctor` del heartbeat ≤ 64 KB; el heartbeat también exige que el dispositivo sea de la persona (403) |
| Instalador y actualización | Descargas solo desde el dominio Forge. `checksums.txt` va **firmado con ed25519** (D131, F117): `forge update` y la auto-actualización verifican la firma con la clave pública embebida y el SHA-256 del archivo, y sin firma válida no instalan nada; la privada solo está en el secreto `FORGE_RELEASE_SIGNING_KEY` de CI. El script de instalación solo verifica el SHA-256: llega por el mismo canal que los artefactos y verificar la firma en él no protege de más (D132). Sin firma de código del SO: ver § Distribución sin firma |
| Auditoría | `audit_log` (`shared/audit`, una tabla que escriben todos los módulos con `audit.record`, D116) para cierres/reaperturas de mes, medidas corregidas con un `parserRev` mayor, cambios de precio por unidad, catálogo, revocaciones, asignar/reasignar usos, confirmar/reabrir día, guardar/quitar la clave de Redmine (sin el secreto), fijar el contexto activo, decidir alias y pedir relectura; las consultas, no (D124) |

## Distribución sin firma (D64)

Objetivo: instalar sin trámites con IT y sin que el antivirus ni el sistema bloqueen Forge. Sin firma de código, se cuida cada punto que miran:

| Riesgo | Medida |
|---|---|
| macOS Gatekeeper bloquea binarios no firmados | Solo evalúa ficheros con atributo de cuarentena, que ponen navegadores y apps de mensajería; `curl` no lo pone. Los binarios arm64 deben llevar al menos firma *ad-hoc*: la pone el linker de Go. Nunca distribuir por descarga desde el navegador |
| macOS llavero pide permiso tras cada actualización | No usar el llavero (credenciales en fichero `0600`) |
| Windows SmartScreen ("Windows protegió su PC") | Salta con ficheros marcados como descargados de internet al abrirlos desde el Explorador. La instalación es por PowerShell y el daemon lo arranca Forge, no el usuario. Pendiente de comprobar en equipos con antivirus (`progress.md` § Dudas abiertas) |
| Defender/antivirus: heurísticas de malware | Ubicación estándar de apps de usuario (`%LOCALAPPDATA%\Programs\forge`), entrada en "Aplicaciones instaladas" (`HKCU\…\Uninstall`), recurso de versión (empresa, producto, descripción), nombre claro en `Run` ("Forge"), sin empaquetadores (UPX), sin PowerShell ofuscado ni `-EncodedCommand`, script de instalación legible |
| Falso positivo en un release | Enviar el binario al portal de muestras de Microsoft como falso positivo (no requiere IT) y no publicar como `latest` hasta resolverlo. Paso del runbook de release |

**Verificación obligatoria** antes del despliegue: instalación, actualización y reinicio en equipos de Hiberus con el antivirus corporativo activo (checklist en `progress.md`). **Plan B**, solo si el bloqueo persiste: firma de código (Apple Developer ID; Azure Artifact Signing en Windows).

## Privacidad (D4, D10)

- **Solo metadatos**: tokens, modelo, tiempos, repo, rama, ruta normalizada, IDs de sesión, origen de la llamada, esfuerzo (D89) y límite de contexto (D107). Nunca prompts, respuestas, código, diffs, comandos ni mensajes de error. Las señales mezclan metadatos y texto, así que el receptor las filtra con **lista blanca** de registros y atributos antes de escribir (D4, principio 7 de `04-acl.md`), con tests que fallan si un texto llega al diario, al contrato o a los logs. El fichero de Copilot CLI lo escribe la herramienta y se filtra al pasarlo al diario (`12-telemetry.md` § Seguridad y privacidad).
- **De GitHub y Redmine**, solo recuentos, estados y fechas: nunca cuerpos de PR, revisiones, comentarios, mensajes de commit, notas de Redmine ni comentarios de horas ajenos (D90).
- Títulos de sesión: opt-in previsto (D4) pero **fuera del MVP** (D80): el daemon nunca los envía.
- Equipo pequeño: un proyecto de una sola persona, o una herramienta que en una PR solo ha usado una persona, puede delatarla; se acepta y se explica en Ajustes › Privacidad (D79).
- Rutas: sin nombre de usuario ni home absoluto.
- Atributos desconocidos (D104): se apunta el nombre y, si es un número, el valor, solo en el diario local; nunca texto. Forge nunca envía señales ni muestras de datos al servidor.
- Visibilidad (D10, D92): cada persona ve su detalle, sus notas de la semana y los agregados del equipo sin nombres; los managers ven todo, incluidas las comparaciones entre personas y el Tu trabajo de cualquiera. Ajustes › Privacidad lo explica tal cual.
- Documentar en la SPA (Ajustes › Privacidad) qué se recoge, exactamente, con ejemplo de evento.

## Observabilidad propia

- **OpenTelemetry (D130)**: trazas, métricas y logs por OTLP (HTTP/protobuf) desde `forge-api` y `forge-worker` (y `forge-cli` en desarrollo). Configuración solo con las variables estándar `OTEL_*`: en local las pone Aspire y los datos se ven en su dashboard (o con `aspire otel traces|logs|spans <recurso>`); en el servidor salen por el agente OTLP local (`http://alloy:4318`, D126) hacia el stack Grafana/Loki/Tempo/Prometheus (parámetros `otel-endpoint` y `otel-headers` del `.env`). `server/src/main/instrumentation.ts` arranca el SDK con `--import` antes que la aplicación; sin endpoint no arranca.
  - **Recurso**: `service.name`, `service.namespace=forge`, `service.version` (versión de la imagen, `FORGE_VERSION`), `service.instance.id`, `deployment.environment.name` (`development`/`production`).
  - **Trazas**: span de servidor HTTP por petición (`{método} {ruta}`, `http.route` de Hono; `/healthz` excluido), llamadas salientes con fetch (JWKS de Keycloak, Redmine, GitHub, models.dev, BCE), consultas SQL dentro de una petición o un job (no el sondeo de pg-boss) y spans de pg-boss `send`/`process {cola}` que continúan la traza de quien encoló. Muestreo: `parentbased_always_on` (volumen bajo, 02 § Escalabilidad).
  - **Métricas**: las HTTP y de runtime de Node de las instrumentaciones, las de mensajería de pg-boss y las de negocio de cada módulo (`forge.ingest.events`, `forge.ingest.ignored_fields`, `forge.valuation.pending`…, con unidades UCUM y atributos de cardinalidad baja: `tool.kind`, `outcome`, `reason` y `field` en la ingesta; en el resto, `forge.*` y las convenciones de OpenTelemetry donde existen (`db.response.status_code`, `os.type`, `host.arch`); nunca persona, evento ni email).
  - **Logs**: JSON a stdout (pino) con `service`, `requestId` y, con OpenTelemetry activo, `trace_id`/`span_id`; los mismos registros se envían por OTLP enlazados a su traza. Los sondeos de salud van a `debug`.
  - **SPA**: no emite telemetría propia. Cada petición a la API lleva un `traceparent` W3C nuevo y muestreado, así la traza de `forge-api` empieza con un id generado en el navegador (sin SDK web ni endpoint OTLP público).
  - **Privacidad (D4)**: ninguna señal lleva tokens, cabeceras `Authorization`, cuerpos de petición o respuesta, prompts, títulos de sesión ni emails; los identificadores internos (uuid) sí, en spans y logs.
- `/admin/health` y su pantalla **Salud** (`/health`, D105): jobs fallidos (pg-boss: el último intento de cada trabajo en 7 días, D171), última pasada de cada job periódico con los atrasados (D171), último barrido de valoración e imputación con sus pendientes por motivo (`sweep_runs`, D102), herramientas sin telemetría o con llamadas que faltan (las que llegan sin tokens, con los días que quedan de diario, D104), registros malformados por versión, versiones de cada harness en uso, peticiones de relectura y su avance, alias pendientes, avisos del campo «Redmine», dispositivos sin conexión (D172) o con CLI antiguo.
- **Telemetría que no llega** (D104): avisa a la persona afectada (`forge status`, statusline, toast, contador de Ajustes) y a los managers (Salud con su contador en el menú, checklist de cierre). Sin email ni Teams en el MVP (D50). El plazo para corregir una tabla de equivalencias sin perder datos son los 30 días del diario.
- La pantalla **Salud** responde con datos de negocio desde Postgres; la telemetría OTLP de Forge es para operar y depurar el servicio.

## Despliegue (D8, D126)

`deploy/compose/` lo **genera Aspire** desde `apphost/apphost.mts` (`make publish`, D129) y se versiona; CI falla si no está al día. Se añade a la infraestructura existente del área, no la sustituye; lo que Forge necesita está en `deploy/README.md` (el aprovisionamiento de la infraestructura sigue los procedimientos internos del área y no se documenta en este repositorio, que es público):

```
forge-api     imagen registry.devhi.com.es/hiberus/forge/server:${FORGE_TAG:-latest}, `node --import …instrumentation.ts src/main/api.ts`
              → puerto 3000 del host (8080 en el contenedor), detrás del proxy inverso con TLS
forge-worker  misma imagen, `src/main/worker.ts`
ambos         red externa `alloy`: telemetría al agente OTLP local (http://alloy:4318)
(Postgres, Keycloak, proxy inverso y agente OTLP existentes: parámetros en deploy/compose/.env)
```

- Imagen única multi-stage para `server`, con `web` compilada en `/app/web`: `forge-api` la sirve como estáticos (rutas de pantalla → `index.html` sin caché; `assets/` con hash, inmutables; sin `FORGE_WEB_DIR`, la de la imagen, así que una imagen nueva la sirve también con un compose sin esa variable). Node 22 ejecuta el TypeScript directamente (*type stripping*): sin paso de compilación.
- Variables: las declara el AppHost (lo que el servidor tiene que rellenar son parámetros y salen en `deploy/compose/.env`): `DATABASE_URL`, `KEYCLOAK_ISSUER`, `KEYCLOAK_AUDIENCE`, `KEYCLOAK_JWKS_URL` (opcional), `KEYCLOAK_CLI_CLIENT_ID`, `LOG_LEVEL`, `SCHEMA_WAIT_SECONDS`, `FORGE_WEB_DIR`, `OTEL_EXPORTER_OTLP_ENDPOINT`/`_HEADERS`/`_PROTOCOL`, `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES`, `ENCRYPTION_KEYS`, `REDMINE_URL`, `WEB_URL`, `MIN_CLI_VERSION`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` y `GITHUB_WEBHOOK_SECRET` (en el contenedor llevan delante `FORGE_`; la organización, `FORGE_GITHUB_ORG`, es una constante del AppHost), `TZ=UTC`, `FORGE_RELEASE_PUBLIC_KEY` y `FORGE_CLI_RELEASES_REPO` (constantes del AppHost, D136), `FORGE_LAUNCH_DATE` (fecha del despliegue al equipo, `2026-12-15`, constante del AppHost en forge-api y forge-worker: issues entregadas desde ella, D179; primer mes que se cierra, D192; comparación de periodos, D201; rechazo de usos y ajustes anteriores, D214; vacía = sin corte), `FORGE_DOWNLOADS_CACHE_DIR` (opcional; por defecto, una carpeta temporal del contenedor), `KEYCLOAK_WEB_CLIENT_ID` (por defecto, `forge-web`), `KEYCLOAK_EXTRA_CLIENT_IDS` (solo en local, para los tests), `NODE_ENV` y `PORT` (cada paquete añade las suyas; se validan con Zod al arrancar). **Zonas**: el proceso y la sesión de Postgres (`TimeZone=UTC` al conectar) trabajan en UTC; el «día», el `period` y las vistas convierten siempre de forma explícita con `AT TIME ZONE 'Europe/Madrid'` (SQL) o con `Clock`/`WorkCalendar` (TS). Nada depende de la zona del contenedor ni del Postgres compartido.
- **Migraciones (D125)**: solo hacia delante y compatibles con la versión anterior del código (expandir/contraer). Las aplica `forge-api` al arrancar, con bloqueo advisory; `forge-worker` espera a que el esquema tenga las migraciones de su imagen. Volver atrás = desplegar la imagen anterior (`FORGE_TAG`), salvo a una anterior al corte de F4 (D214) una vez hecho su borrado: solo vuelve si se restaura la copia antes de publicar el CLI.
- `forge-api` comprueba al arrancar que el Postgres es ≥ 15 y no arranca si no lo es.
- CI (GitHub Actions): lint + tests + `aspire do push` (construye `server/Dockerfile` y publica en el **Harbor del área** `registry.devhi.com.es/hiberus/forge/server:<versión>` y `:latest`) en tag `server-v*`. La imagen lleva su `HEALTHCHECK` (`/healthz` en forge-api). Sin SSH desde CI: el servidor comprueba `:latest` cada pocos minutos y redespliega si cambia; `FORGE_TAG` fija una versión (D126). Un campo nuevo del contrato se publica en `server-v*` antes que en la `cli-v*` que lo emite (D112).
- Postgres ≥ 15 y Keycloak los gestiona el equipo: la BD `forge` y su usuario propietario se dan de alta con el procedimiento del área; `deploy/keycloak/forge-clients.json` trae los clientes y roles de Forge, que se importan en el realm existente.
- **Copias (D127)**: las diarias del Postgres existente (RPO 24 h; comprobar que incluyen la BD `forge`). Restauración con relectura del diario de los dispositivos (30 días) desde la fecha de la copia y reconciliación `[Forge]` de Redmine; prueba trimestral. Procedimiento en `deploy/README.md`.

## Testing

| Capa | Herramienta | Qué se prueba |
|---|---|---|
| Dominio (TS) | Vitest | Invariantes, resolución de atribución, valoración, cierre. Sin I/O |
| ACL (TS) | Vitest + fixtures | Traductores Redmine/GitHub/models.dev/BCE con fixtures con la forma de respuestas reales, sin datos reales |
| API/Postgres | Vitest + Testcontainers (un contenedor por ejecución, una base por fichero) | Casos de uso extremo a extremo, autorización, idempotencia de ingesta |
| Telemetría (TS) | Vitest + `InMemorySpanExporter` | Nombre y atributos de los spans propios, métricas de negocio de cada paquete, arranque del SDK solo con endpoint (D130) |
| Despliegue | `make check-publish` en CI | `deploy/compose/` es la salida actual de `aspire publish` (D129) |
| Receptor y traductores (Go) | `go test` + `testdata/` | Lista blanca (ningún texto ni email llega al diario), 200 solo tras escribir, peticiones con `Origin` y envíos sin JSON rechazados; fixtures por herramienta; `eventId` determinista; repetir la traducción no duplica; registro malformado descartado sin parar a los demás; estados de D104 |
| Puerto y servicio | `cli/internal/service/e2e_test.go` en CI, con launchd y systemd de verdad | No se pierde ninguna llamada al caer, relevar o actualizar el receptor (D215), ni al reinstalar el servicio; un binario roto no cierra el puerto; al desinstalar no queda nada |
| Herramientas reales | `tools/otlp-viability`, a mano (`otlp-viability.yml`: macOS, Linux, Windows, WSL con y sin systemd) | Ninguna herramienta pierde llamadas aunque el receptor caiga (D215) |
| Activación | `TestActivationEndToEnd` (`cli/internal/update`), con el CLI publicado, el servicio y las herramientas de verdad: Linux, en CI; macOS, Windows y WSL, a mano (`otlp-viability.yml`, `what=activation`) antes de cada versión previa y del corte | El CLI se actualiza solo, sin que nadie ejecute nada, y llega el uso de cada herramienta; desinstalar deja los ficheros como estaban; instalar de cero con `forge setup` |
| CLI | `go test` | Setup, estado y doctor en texto, clave de Redmine, statusline y actualización de extremo a extremo |
| SPA | Vitest (la lógica de cada pantalla) y Playwright en `web/e2e` | Horas y Tu trabajo, Primeros pasos, Salud, Issues, Proyectos, Equipo, la navegación y los fallos de carga |
| Contrato | Validación de fixtures Go contra `usage-event.v1.schema.json` en CI | El CLI nunca emite algo que el servidor rechace |

Regla: **ningún paquete de trabajo se cierra sin tests** que cubran sus criterios de aceptación.

Reglas para que los tests sean deterministas, aislados y baratos (issue #3):

- **Sin reloj ni azar en las aserciones**: hora fija inyectada (`fixedClock` en TS, un `func() time.Time` en Go); nada de `Date.now()`/`time.Now()` cuyo valor decida el resultado. El azar, solo con semilla.
- **Sin esperas fijas**: se sondea con plazo (`until(check, timeout)`), nunca `sleep(80)`. Una carrera se prueba con un enganche que la provoca en el instante exacto, no con pausas.
- **Cada test, aislado**: crea sus propios datos (ids, personas, repos…) y pasa solo y en cualquier orden; lo compartido en `beforeAll` es de solo lectura. La integración corre en orden aleatorio (la semilla sale en el log; se repite con `--sequence.seed`) y `tools/test-isolation/run.sh` ejecuta cada test solo.
- **Un Postgres por ejecución**: un `globalSetup` arranca un contenedor, migra una base plantilla y cada fichero copia la suya (`startTestDb()`/`stopTestDb()`, `CREATE DATABASE … TEMPLATE`). Los ficheros a la vez, la mitad de los núcleos (`FORGE_TEST_MAX_WORKERS`). El xmin de los barridos es de todo el clúster: los tests de barridos esperan con `settledUsageHistory`.
- **La API de los tests es la de producción**: `buildTestApp()` usa el mismo `composeApi` que `start-api.ts`, con fuentes de fixtures, tokens de `test/support/jwt.ts` y las señales al worker registradas.
- **Un test por regresión real, no por cobertura**: cada fallo visto en producción o en CI deja un test que lo reproduce; no se añaden tests solo para subir un porcentaje.
- **Nada de reintentos automáticos** (`retry`, `--count` hasta que pase) para tapar un test inestable: se busca la causa y se arregla. En CI el CLI corre con `go test -race`.
