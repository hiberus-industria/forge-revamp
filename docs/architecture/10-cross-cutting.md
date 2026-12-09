# 10 · Transversal: seguridad, privacidad, operación, testing

## Seguridad

| Aspecto | Medida |
|---|---|
| Identidad | Keycloak (lo gestiona el equipo; accesible desde internet para dispositivos fuera de la red; realm como código en `deploy/keycloak/`, con mapper de audiencia `forge-api`). Clientes: `forge-web` (público, PKCE), `forge-cli` (público, device authorization grant, `offline_access`), `forge-api` (bearer-only). Roles de cliente: `forge-user`, `forge-manager` |
| Tokens en dispositivo | Refresh token en `~/forge/state/credentials`: cifrado con **DPAPI** de usuario en Windows; fichero `0600` en macOS/Linux/WSL. **No** se usa el llavero: sin firma de código, macOS pediría permiso tras cada actualización (D64). Solo el daemon refresca (lock), para evitar carreras con la rotación de refresh tokens |
| Dispositivos | Registro vinculado a persona; revocables desde SPA; el servidor rechaza eventos de dispositivos revocados o que no son de la persona del token |
| Secretos de terceros | Clave Redmine cifrada AES-256-GCM. Claves maestras en un **anillo** (`ENCRYPTION_KEYS_FILE`, secreto Docker: `{versión: clave}` y la versión activa); cada credencial guarda su `key_version`. Rotar = añadir una versión, activarla y lanzar el job de recifrado; la versión vieja se quita cuando no la usa ninguna fila. Copia del anillo fuera del servidor (gestor de secretos del equipo), junto al procedimiento de copias. Clave privada GitHub App y secreto webhook como secretos Docker |
| Webhooks | Verificación HMAC `X-Hub-Signature-256` |
| Transporte | HTTPS vía proxy inverso existente en Hetzner |
| SPA | Tokens solo en memoria (`oidc-client-ts` con renovación silenciosa; sin `localStorage`). Mismo origen que la API, sin CORS. La API sirve las cabeceras `Content-Security-Policy` restrictiva (`default-src 'self'`; `connect-src` solo la propia API y Keycloak), `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin` y `frame-ancestors 'none'`. Los títulos de GitHub y Redmine se muestran como texto, nunca como HTML |
| Entrada | Validación Zod de todo payload (en la ingesta de `usage-event.v1`, `strip`: los campos desconocidos se ignoran y se registran, D112); límites de ingesta: lote ≤ 500 eventos, cuerpo ≤ 1 MB comprimido y ≤ 10 MB descomprimido (se corta al pasar, sin descomprimir más), 60 lotes/min por dispositivo (30.000 eventos/min: el backfill de un mes cabe de sobra) con 429 y `Retry-After`, `collectors` y `doctor` del heartbeat ≤ 64 KB; el heartbeat también exige que el dispositivo sea de la persona (403) |
| Instalador | Checksums SHA-256 del release verificados por el script; descargas solo desde el dominio Forge. Sin firma de código: ver § Distribución sin firma |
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

- Logs estructurados JSON (pino) con `requestId`, `deviceId`, `job`.
- `/admin/health` y su pantalla **Salud** (`/health`, D105): jobs fallidos (pg-boss), último barrido de valoración e imputación con sus pendientes por motivo (`sweep_runs`, D102), recolectores en pausa y con errores de parseo por versión con los días que quedan antes de perder datos (retención por harness en la configuración del servidor), versiones de cada harness en uso (y cuáles no están probadas: cada una se revisa una vez y se añade su fixture, D104), peticiones de relectura y su avance, alias pendientes, avisos del campo «Redmine», dispositivos sin heartbeat > 48 h o con CLI antiguo.
- **Cambios de formato de los harnesses** (D104): un recolector en pausa avisa a la persona afectada (`forge status`, statusline, toast, contador de Ajustes) y a los managers (Salud con su contador en el menú, checklist de cierre). Sin email ni Teams en el MVP (D50). El plazo para publicar el arreglo es la retención del harness (Claude Code ~30 días).
- Métricas mínimas en logs; sin stack de observabilidad adicional en MVP.

## Despliegue (Hetzner, D8, D126)

`deploy/docker-compose.yml` (añade a la infraestructura existente, no la sustituye; runbook en `deploy/README.md`):

```
forge-api     imagen registry.devhi.com.es/forge/server, `node src/main/api.ts`    → puerto interno 8080 (Traefik, labels)
forge-worker  misma imagen, `node src/main/worker.ts`
(Postgres, Keycloak y Traefik existentes: redes Docker externas y variables en forge.env)
```

- Imagen única multi-stage para `server` (incluirá `web` compilada como estáticos servidos por la API, P2.1a). Node 22 ejecuta el TypeScript directamente (*type stripping*): sin paso de compilación.
- Variables: `DATABASE_URL`, `KEYCLOAK_ISSUER`, `KEYCLOAK_AUDIENCE`, `KEYCLOAK_JWKS_URL` (opcional, red interna), `ENCRYPTION_KEYS_FILE`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_FILE`, `GITHUB_WEBHOOK_SECRET`, `REDMINE_BASE_URL`, `PUBLIC_BASE_URL`, `TZ=UTC` (cada paquete añade las suyas; se validan con Zod al arrancar). **Zonas**: el proceso y la sesión de Postgres (`TimeZone=UTC` al conectar) trabajan en UTC; el «día», el `period` y las vistas convierten siempre de forma explícita con `AT TIME ZONE 'Europe/Madrid'` (SQL) o con `Clock`/`WorkCalendar` (TS). Nada depende de la zona del contenedor ni del Postgres compartido.
- **Migraciones (D125)**: solo hacia delante y compatibles con la versión anterior del código (expandir/contraer). Las aplica `forge-api` al arrancar, con bloqueo advisory; `forge-worker` espera a que el esquema tenga las migraciones de su imagen. Volver atrás = desplegar la imagen anterior (`FORGE_TAG`).
- `forge-api` comprueba al arrancar que el Postgres es ≥ 15 y no arranca si no lo es.
- CI (GitHub Actions): lint + tests + build de la imagen → push al **Harbor del área** (`registry.devhi.com.es/forge/server:<versión>` y `:latest`) en tag `server-v*`. Sin SSH: el automatismo del servidor trae la versión nueva (D126). Un campo nuevo del contrato se publica en `server-v*` antes que en la `cli-v*` que lo emite (D112).
- Postgres ≥ 15 y Keycloak los gestiona el equipo: `deploy/db/create.sql` (BD y usuario) y `deploy/keycloak/forge-clients.json` (clientes y roles de Forge, importados en el realm existente).
- **Copias (D127)**: las diarias del Postgres existente (RPO 24 h; comprobar que incluyen la BD `forge`). Restauración con relectura de los dispositivos desde la fecha de la copia y reconciliación `[Forge]` de Redmine; prueba trimestral. Procedimiento en `deploy/README.md`.

## Testing

| Capa | Herramienta | Qué se prueba |
|---|---|---|
| Dominio (TS) | Vitest | Invariantes, resolución de atribución, valoración, cierre. Sin I/O |
| ACL (TS) | Vitest + fixtures | Traductores Redmine/GitHub/models.dev/BCE con respuestas reales anonimizadas |
| API/Postgres | Vitest + Testcontainers | Casos de uso extremo a extremo, autorización, idempotencia de ingesta |
| Recolectores (Go) | `go test` + `testdata/` | Fixtures por versión de herramienta (cubren `Tested()`); eventId determinista; dedupe; política de D104 con un recolector `fake`: registro malformado avanza el cursor, formato no reconocido y umbral del 20 % pausan sin moverlo, fuente activa sin datos 24 h pausa, el primer evento saca de la pausa; comprobaciones de sentido de cada harness; VS Code no trunca en pausa ni con errores; `forge debug schema` no escribe ningún valor |
| CLI | `go test` + `teatest` (Bubble Tea) | Flujos de setup y use |
| SPA | Vitest + Testing Library; 1-2 Playwright (login + «Horas») | Componentes críticos |
| Contrato | Validación de fixtures Go contra `usage-event.v1.schema.json` en CI | El CLI nunca emite algo que el servidor rechace |

Regla: **ningún paquete de trabajo se cierra sin tests** que cubran sus criterios de aceptación.
