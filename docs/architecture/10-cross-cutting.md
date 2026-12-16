# 10 · Transversal: seguridad, privacidad, operación, testing

## Seguridad

| Aspecto | Medida |
|---|---|
| Identidad | Keycloak (lo gestiona el equipo; accesible desde internet para dispositivos fuera de la red; realm como código en `deploy/keycloak/`, con mapper de audiencia `forge-api`). Clientes sin *full scope*: su scope son solo los roles de `forge-api`, así que un token de Forge no lleva la audiencia ni los roles de otras apps del realm; la API exige `aud=forge-api` y `azp` de un cliente de Forge, porque en un realm compartido los tokens de otras apps también pueden llevar `aud=forge-api` (D188). Clientes: `forge-web` (público, PKCE), `forge-cli` (público, device authorization grant, `offline_access`), `forge-api` (bearer-only). Roles de cliente: `forge-user`, `forge-manager` |
| Tokens en dispositivo | Refresh token en `~/forge/state/credentials`: cifrado con **DPAPI** de usuario en Windows; fichero `0600` en macOS/Linux/WSL. **No** se usa el llavero: sin firma de código, macOS pediría permiso tras cada actualización (D64). Solo el daemon refresca (lock), para evitar carreras con la rotación de refresh tokens |
| Dispositivos | Registro vinculado a persona; revocables desde SPA; el servidor rechaza eventos de dispositivos revocados o que no son de la persona del token |
| Secretos de terceros | Clave Redmine cifrada AES-256-GCM. Claves maestras en un **anillo** (`FORGE_ENCRYPTION_KEYS`, secreto del `.env` del servidor: `versión:<32 bytes en base64>` separadas por comas, la activa primero); cada credencial guarda su `key_version`. Sin anillo (o sin `FORGE_REDMINE_URL`), Forge arranca sin Redmine. Rotar = añadir una versión, activarla y lanzar el job de recifrado; la versión vieja se quita cuando no la usa ninguna fila. Copia del anillo fuera del servidor (gestor de secretos del equipo), junto al procedimiento de copias. Clave privada GitHub App y secreto webhook como secretos Docker |
| Webhooks | Verificación HMAC `X-Hub-Signature-256` |
| Transporte | HTTPS vía proxy inverso existente en Hetzner |
| SPA | Tokens solo en memoria (`oidc-client-ts`; sin `localStorage` ni `sessionStorage`): durante la sesión, el token se renueva con el refresh token, sin iframes; al recargar, la SPA vuelve a pedir el login a Keycloak con una redirección de página completa y, con su sesión viva, vuelve sin pedir nada (no depende de cookies de terceros). Solo el `state` y el `code_verifier` de PKCE pasan por `sessionStorage` mientras dura la redirección (P2.1a). El issuer y el cliente los da `GET /v1/web/config`. Mismo origen que la API, sin CORS. La API sirve en todas sus respuestas la `Content-Security-Policy` restrictiva (`default-src 'self'`, `script-src` y `style-src` `'self'` sin `'unsafe-inline'`; `connect-src` solo la propia API y el origen del issuer de Keycloak; `object-src 'none'`, `base-uri 'self'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin` y `frame-ancestors 'none'`. Los títulos de GitHub y Redmine se muestran como texto, nunca como HTML |
| Entrada | Validación Zod de todo payload (en la ingesta de `usage-event.v1`, `strip`: los campos desconocidos se ignoran y se registran, D112); límites de ingesta: lote ≤ 500 eventos, cuerpo ≤ 1 MB comprimido y ≤ 10 MB descomprimido (se corta al pasar, sin descomprimir más), 60 lotes/min por dispositivo (30.000 eventos/min: el backfill de un mes cabe de sobra) con 429 y `Retry-After`, `collectors` y `doctor` del heartbeat ≤ 64 KB; el heartbeat también exige que el dispositivo sea de la persona (403) |
| Instalador y actualización | Descargas solo desde el dominio Forge. `checksums.txt` va **firmado con ed25519** (D131, F117): `forge update` y la auto-actualización verifican la firma con la clave pública embebida y el SHA-256 del archivo, y sin firma válida no instalan nada; la privada solo está en el secreto `FORGE_RELEASE_SIGNING_KEY` de CI. El script de instalación solo verifica el SHA-256: llega por el mismo canal que los artefactos y verificar la firma en él no protege de más (D132). Sin firma de código del SO: ver § Distribución sin firma |
| Auditoría | `audit_log` (`shared/audit`, una tabla que escriben todos los módulos con `audit.record`, D116) para cierres/reaperturas de mes, medidas sustituidas por `parserRev`, cambios de precio por unidad, catálogo, revocaciones, asignar/reasignar usos, confirmar/reabrir día, guardar/quitar la clave de Redmine (sin el secreto), decidir alias, pedir relectura y la lectura por un manager del detalle de otra persona (una fila por persona y día) (D124) |

## Distribución sin firma (D64)

Objetivo: instalar sin trámites con IT y sin que el antivirus ni el sistema bloqueen Forge. Sin firma de código, se cuida cada punto que miran:

| Riesgo | Medida |
|---|---|
| macOS Gatekeeper bloquea binarios no firmados | Solo evalúa ficheros con atributo de cuarentena, que ponen navegadores y apps de mensajería; `curl` no lo pone. Los binarios arm64 deben llevar al menos firma *ad-hoc*: la pone el linker de Go. Nunca distribuir por descarga desde el navegador |
| macOS llavero pide permiso tras cada actualización | No usar el llavero (credenciales en fichero `0600`) |
| Windows SmartScreen ("Windows protegió su PC") | Salta con ficheros marcados como descargados de internet al abrirlos desde el Explorador. La instalación es por PowerShell y el daemon lo arranca Forge, no el usuario. **Verificar en P1.7** que no aparece |
| Defender/antivirus: heurísticas de malware | Ubicación estándar de apps de usuario (`%LOCALAPPDATA%\Programs\forge`), entrada en "Aplicaciones instaladas" (`HKCU\…\Uninstall`), recurso de versión (empresa, producto, descripción), nombre claro en `Run` ("Forge"), sin empaquetadores (UPX), sin PowerShell ofuscado ni `-EncodedCommand`, script de instalación legible |
| Falso positivo en un release | Enviar el binario al portal de muestras de Microsoft como falso positivo (no requiere IT) y no publicar como `latest` hasta resolverlo. Paso del runbook de release |

**Verificación obligatoria** antes del despliegue: instalación, actualización y reinicio en equipos de Hiberus con el antivirus corporativo activo (checklist en `progress.md`). **Plan B**, solo si el bloqueo persiste: firma de código (Apple Developer ID; Azure Artifact Signing en Windows).

## Privacidad (D4, D10)

- **Solo metadatos**: tokens, modelo, tiempos, repo, rama, ruta normalizada, IDs de sesión, origen de la llamada, esfuerzo (D89) y límite de contexto (D107). Nunca prompts, respuestas, código, diffs, comandos ni mensajes de error. Las fuentes mezclan metadatos y texto, así que los recolectores leen con **lista blanca** de tipos de registro y campos (D4, principio 7 de `04-acl.md`): structs sin campos de contenido y tests con fixtures que fallan si un texto llega al contrato o a los logs.
- **De GitHub y Redmine**, solo recuentos, estados y fechas: nunca cuerpos de PR, revisiones, comentarios, mensajes de commit, notas de Redmine ni comentarios de horas ajenos (D90).
- Títulos de sesión: opt-in previsto (D4) pero **fuera del MVP** (D80): el daemon nunca los envía.
- Equipo pequeño: un proyecto de una sola persona, o una herramienta que en una PR solo ha usado una persona, puede delatarla; se acepta y se explica en Ajustes › Privacidad (D79).
- Rutas: sin nombre de usuario ni home absoluto.
- Diagnóstico de formatos (D104): `forge debug schema` solo vuelca estructura (nombres de tablas, columnas y claves, tipos y recuentos), nunca valores; se guarda en local y la persona decide si lo comparte. Forge nunca envía muestras de datos al servidor.
- Visibilidad (D10, D92): cada persona ve su detalle, sus notas de la semana y los agregados del equipo sin nombres; los managers ven todo, incluidas las comparaciones entre personas y el Tu trabajo de cualquiera. Ajustes › Privacidad lo explica tal cual.
- Documentar en la SPA (Ajustes › Privacidad) qué se recoge, exactamente, con ejemplo de evento.

## Observabilidad propia

- **OpenTelemetry (D130)**: trazas, métricas y logs por OTLP (HTTP/protobuf) desde `forge-api` y `forge-worker` (y `forge-cli` en desarrollo). Configuración solo con las variables estándar `OTEL_*`: en local las pone Aspire y los datos se ven en su dashboard (o con `aspire otel traces|logs|spans <recurso>`); en el servidor van al stack Grafana/Loki/Tempo/Prometheus de `otel.devhi.com.es` (parámetros `otel-endpoint` y `otel-headers` del `.env`). `server/src/main/instrumentation.ts` arranca el SDK con `--import` antes que la aplicación; sin endpoint no arranca.
  - **Recurso**: `service.name`, `service.namespace=forge`, `service.version` (versión de la imagen, `FORGE_VERSION`), `service.instance.id`, `deployment.environment.name` (`development`/`production`).
  - **Trazas**: span de servidor HTTP por petición (`{método} {ruta}`, `http.route` de Hono; `/healthz` excluido), llamadas salientes con fetch (JWKS de Keycloak; después Redmine, GitHub, models.dev, BCE), consultas SQL dentro de una petición o un job (no el sondeo de pg-boss) y spans de pg-boss `send`/`process {cola}` que continúan la traza de quien encoló. Muestreo: `parentbased_always_on` (volumen bajo, 02 § Escalabilidad).
  - **Métricas**: las HTTP y de runtime de Node de las instrumentaciones, las de mensajería de pg-boss y las de negocio de cada módulo (`forge.ingest.events`, `forge.ingest.ignored_fields`, `forge.sweep.pending`…, con unidades UCUM y atributos de cardinalidad baja: `tool.kind`, `outcome`, `reason`; nunca persona, evento ni email).
  - **Logs**: JSON a stdout (pino) con `requestId`, `deviceId`, `job` y, con OpenTelemetry activo, `trace_id`/`span_id`; los mismos registros se envían por OTLP enlazados a su traza. Los sondeos de salud van a `debug`.
  - **SPA (P2.1a)**: no emite telemetría propia. Cada petición a la API lleva un `traceparent` W3C nuevo y muestreado, así la traza de `forge-api` empieza con un id generado en el navegador (sin SDK web ni endpoint OTLP público; la CSP no cambia).
  - **Privacidad (D4)**: ninguna señal lleva tokens, cabeceras `Authorization`, cuerpos de petición o respuesta, prompts, títulos de sesión ni emails; los identificadores internos (uuid) sí, en spans y logs.
- `/admin/health` y su pantalla **Salud** (`/health`, D105): jobs fallidos (pg-boss: el último intento de cada trabajo en 7 días, D171), última pasada de cada job periódico con los atrasados (D171), último barrido de valoración e imputación con sus pendientes por motivo (`sweep_runs`, D102), recolectores en pausa y con errores de parseo por versión con los días que quedan antes de perder datos (retención por harness en la configuración del servidor), versiones de cada harness en uso (y cuáles no están probadas: cada una se revisa una vez y se añade su fixture, D104), peticiones de relectura y su avance, alias pendientes, avisos del campo «Redmine», dispositivos sin conexión (D172) o con CLI antiguo. La retención de cada harness y las herramientas que no se pueden releer viven en `server/src/main/health.ts`.
- **Cambios de formato de los harnesses** (D104): un recolector en pausa avisa a la persona afectada (`forge status`, statusline, toast, contador de Ajustes) y a los managers (Salud con su contador en el menú, checklist de cierre). Sin email ni Teams en el MVP (D50). El plazo para publicar el arreglo es la retención del harness (Claude Code ~30 días).
- La pantalla **Salud** responde con datos de negocio desde Postgres; la telemetría OTLP es para operar y depurar el servicio, no sustituye a Salud.

## Despliegue (D8, D126)

`deploy/compose/` lo **genera Aspire** desde `apphost/apphost.mts` (`make publish`, D129) y se versiona; CI falla si no está al día. Se añade a la infraestructura existente del área, no la sustituye; lo que Forge necesita está en `deploy/README.md` (el aprovisionamiento de la infraestructura sigue los procedimientos internos del área y no se documenta en este repositorio, que es público):

```
forge-api     imagen registry.devhi.com.es/hiberus/forge/server:${FORGE_TAG:-latest}, `node --import …instrumentation.ts src/main/api.ts`
              → puerto 3000 del host (8080 en el contenedor), detrás del proxy inverso con TLS
forge-worker  misma imagen, `src/main/worker.ts`
ambos         red externa `alloy`: telemetría al agente OTLP local (http://alloy:4318)
(Postgres, Keycloak, proxy inverso y agente OTLP existentes: parámetros en deploy/compose/.env)
```

- Imagen única multi-stage para `server`, con `web` compilada en `/app/web`: `forge-api` la sirve como estáticos (rutas de pantalla → `index.html` sin caché; `assets/` con hash, inmutables; sin `FORGE_WEB_DIR`, la de la imagen, así que una imagen nueva la sirve también con el compose anterior; P2.1a). Node 22 ejecuta el TypeScript directamente (*type stripping*): sin paso de compilación.
- Variables: las declara el AppHost (lo que el servidor tiene que rellenar son parámetros y salen en `deploy/compose/.env`): `DATABASE_URL`, `KEYCLOAK_ISSUER`, `KEYCLOAK_AUDIENCE`, `KEYCLOAK_JWKS_URL` (opcional), `OTEL_EXPORTER_OTLP_ENDPOINT`/`_HEADERS`/`_PROTOCOL`, `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES`, `ENCRYPTION_KEYS_FILE`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` y `GITHUB_WEBHOOK_SECRET` (`FORGE_GITHUB_*` en el contenedor; la organización, `FORGE_GITHUB_ORG`, es una constante del AppHost), `REDMINE_BASE_URL`, `PUBLIC_BASE_URL`, `TZ=UTC`, `FORGE_RELEASE_PUBLIC_KEY` y `FORGE_CLI_RELEASES_REPO` (constantes del AppHost, D136), `FORGE_LAUNCH_DATE` (fecha del despliegue al equipo, `2026-12-15`, constante del AppHost en forge-api: issues entregadas desde ella, D179; vacía = sin corte), `FORGE_DOWNLOADS_CACHE_DIR` (opcional; por defecto, una carpeta temporal del contenedor) (cada paquete añade las suyas; se validan con Zod al arrancar). **Zonas**: el proceso y la sesión de Postgres (`TimeZone=UTC` al conectar) trabajan en UTC; el «día», el `period` y las vistas convierten siempre de forma explícita con `AT TIME ZONE 'Europe/Madrid'` (SQL) o con `Clock`/`WorkCalendar` (TS). Nada depende de la zona del contenedor ni del Postgres compartido.
- **Migraciones (D125)**: solo hacia delante y compatibles con la versión anterior del código (expandir/contraer). Las aplica `forge-api` al arrancar, con bloqueo advisory; `forge-worker` espera a que el esquema tenga las migraciones de su imagen. Volver atrás = desplegar la imagen anterior (`FORGE_TAG`).
- `forge-api` comprueba al arrancar que el Postgres es ≥ 15 y no arranca si no lo es.
- CI (GitHub Actions): lint + tests + `aspire do push` (construye `server/Dockerfile` y publica en el **Harbor del área** `registry.devhi.com.es/hiberus/forge/server:<versión>` y `:latest`) en tag `server-v*`. La imagen lleva su `HEALTHCHECK` (`/healthz` en forge-api). Sin SSH desde CI: el servidor comprueba `:latest` cada pocos minutos y redespliega si cambia; `FORGE_TAG` fija una versión (D126). Un campo nuevo del contrato se publica en `server-v*` antes que en la `cli-v*` que lo emite (D112).
- Postgres ≥ 15 y Keycloak los gestiona el equipo: la BD `forge` y su usuario propietario se dan de alta con el procedimiento del área; `deploy/keycloak/forge-clients.json` trae los clientes y roles de Forge, que se importan en el realm existente.
- **Copias (D127)**: las diarias del Postgres existente (RPO 24 h; comprobar que incluyen la BD `forge`). Restauración con relectura de los dispositivos desde la fecha de la copia y reconciliación `[Forge]` de Redmine; prueba trimestral. Procedimiento en `deploy/README.md`.

## Testing

| Capa | Herramienta | Qué se prueba |
|---|---|---|
| Dominio (TS) | Vitest | Invariantes, resolución de atribución, valoración, cierre. Sin I/O |
| ACL (TS) | Vitest + fixtures | Traductores Redmine/GitHub/models.dev/BCE con respuestas reales anonimizadas |
| API/Postgres | Vitest + Testcontainers (un contenedor por ejecución, una base por fichero) | Casos de uso extremo a extremo, autorización, idempotencia de ingesta |
| Telemetría (TS) | Vitest + `InMemorySpanExporter` | Nombre y atributos de los spans propios, métricas de negocio de cada paquete, arranque del SDK solo con endpoint (D130) |
| Despliegue | `make check-publish` en CI | `deploy/compose/` es la salida actual de `aspire publish` (D129) |
| Recolectores (Go) | `go test` + `testdata/` | Fixtures por versión de herramienta (cubren `Tested()`); eventId determinista; dedupe; política de D104 con un recolector `fake`: registro malformado avanza el cursor, formato no reconocido y umbral del 20 % pausan sin moverlo, fuente activa sin datos 24 h pausa, el primer evento saca de la pausa; comprobaciones de sentido de cada harness; VS Code no trunca en pausa ni con errores; `forge debug schema` no escribe ningún valor |
| CLI | `go test` + `teatest` (Bubble Tea) | Flujos de setup y use |
| SPA | Vitest + Testing Library; 1-2 Playwright (login + «Horas») | Componentes críticos |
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
